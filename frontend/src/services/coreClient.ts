// 前端侧与算法 Worker 通信的客户端：Promise 风格的扁平 RPC。
// 以后切换到后端 API 时，只需要替换这个文件里的实现，界面与 store 不用动。

import type { CoreRequest, CoreResponse, DesignGenResult } from '../workers/worker';

type Method = CoreRequest['method'];

// Only inputs used to reconstruct a placement. A position rebuild intentionally
// drops free sculpting, and only after confirmation and successful commit.
type Step = {method:Method; args?:Record<string,unknown>;rimRebuild?:boolean};
const replayable = new Set<Method>([
  'open_stl','open_mesh','append_mesh','select_tooth','extract_component',
  'recon_edit','recon_undo','recon_reset','set_axis','detect_margin','follow_margin',
  'sink_margin','design_crown','shape_crown','transform_crown',
]);
export class CoreClient {
  private steps: Step[] = [];
  private session?: {worker:Worker; steps:Step[]};
  private candidate?: CoreClient;
  private disposed = false;
  private worker: Worker;
  private failure?: Error;
  private seq = 0;
  private pending = new Map<
    number,
    { resolve: (v: unknown, fittedTemplate?: Float64Array) => void; reject: (e: Error) => void }
  >();

  constructor() {
    this.worker = new Worker(new URL('../workers/worker.ts', import.meta.url), {
      type: 'module',
    });
    this.attach();
  }

  private attach() {
    this.failure = undefined;
    this.worker.onmessage = (event: MessageEvent<CoreResponse>) => {
      const res = event.data;
      const slot = this.pending.get(res.id);
      if (!slot) return;
      this.pending.delete(res.id);
      if (res.ok) slot.resolve(res.result, res.fittedTemplate);
      else slot.reject(new Error(res.error));
    };
    const failed = (detail?: string) => {
      this.failure = new Error(detail || '几何内核加载失败或已中断，请保存当前修改并重新打开工作台。');
      for (const [, slot] of this.pending) {
        slot.reject(this.failure);
      }
      this.pending.clear();
      this.worker.terminate();
    };
    this.worker.onerror = event => failed(event.message);
    this.worker.onmessageerror = () => failed('几何计算结果无法读取，请重新打开工作台。');
  }

  call<T>(
    method: Method,
    args?: Record<string, unknown>,
    transfer?: Transferable[]
  ): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('计算已取消'));
    if (this.failure) return Promise.reject(this.failure);
    // Keep an independent input copy before postMessage detaches a transferred scan.
    const step: Step | null = replayable.has(method)
      ? {method,args: structuredClone(args)} : null;
    const groovePlan = method === 'update_groove' ? structuredClone(args?.plan) : undefined;
    const rim = method === 'apply_rim_axis' ? structuredClone(args) : undefined;
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value, fittedTemplate) => {
          // A proposal is single-use and revision-bound. Replay only the
          // accepted geometry, never a search or a failed attempt.
          if(rim){
            const {axis,marginPoints}=value as {axis:number[];marginPoints:Float32Array};
            const {tooth,plan,gridStep}=rim;
            this.steps.push({method:'set_axis',args:{axis:axis.slice()}},
              {method:'design_crown',rimRebuild:true,args:{tooth,plan,gridStep,marginPoints:Array.from(marginPoints),fittedTemplate}});
          }
          // Rebuilds replay the last design (including its fitted template).
          // Fold a successful groove change into it, even when resetting a placement.
          if (groovePlan) {
            const design = this.steps.filter(s => s.method === 'design_crown').at(-1);
            if (design?.args) this.steps[this.steps.indexOf(design)]={...design,args:{...design.args,plan:groovePlan}};
          }
          if (step) {
            if (method === 'design_crown' && fittedTemplate && step.args) {
              step.args.fittedTemplate = fittedTemplate;
            }
            if (method === 'open_mesh' || method === 'open_stl') this.steps = [];
            if (method === 'extract_component' || method === 'select_tooth') {
              this.steps = this.steps.filter(s => ['open_mesh','open_stl','append_mesh'].includes(s.method));
            }
            // A refit inherits the committed placement. Only replay the refit
            // when placement depends on it, never an unsaved freehand stroke.
            if (method === 'design_crown' && step.args?.preserveEdits &&
                !this.steps.some(s => s.method === 'transform_crown')) {
              delete step.args.preserveEdits;
            }
            if ((method === 'design_crown' && !step.args?.preserveEdits) || method === 'shape_crown' ||
                (method === 'transform_crown' && args?.resetFirst)) {
              this.steps = this.steps.filter(s => s.method !== 'transform_crown');
            }
            this.steps.push(step);
          }
          resolve(value as T);
        },
        reject,
      });
      const req = { id, method, ...(args ? { args } : {}) } as CoreRequest;
      this.worker.postMessage(req, transfer ?? []);
    });
  }

  // Enqueue the checkpoint before any tools can mutate the active case. Replay
  // inputs are immutable, so this never copies the original scan buffers.
  beginEdit() {
    this.session={worker:this.worker,steps:this.steps.slice()};
    return this.call('begin_edit_session');
  }

  async finishEdit(discard:boolean) {
    const session=this.session;
    if (!session) return;
    if (session.worker!==this.worker) {
      // A placement calculation adopted a second worker. The original holds
      // the precise freehand history which cannot be reproduced from steps.
      if (!discard) {
        session.worker.terminate();
        this.session=undefined;
        return;
      }
      this.shutdown();
      this.worker=session.worker;
      this.attach();
    }
    const done=this.call('end_edit_session',{discard});
    if (!discard) this.session=undefined;
    await done;
    if (discard && this.session===session) {
      this.steps=session.steps;
      this.session=undefined;
    }
  }

  // WASM calls are synchronous. Run placement in a disposable worker so Cancel
  // stops the CPU work immediately and leaves the original edit stack intact.
  async place<T extends DesignGenResult>(args:Record<string,unknown>, progress:(label:string,step:number,count:number)=>void,
    protection?: {weights:Float32Array; indices:Uint32Array},restoreRim?:DesignGenResult):Promise<T> {
    if (this.candidate || this.disposed) throw new Error('暂时无法开始就位计算');
    if(restoreRim&&(!args.resetFirst||!this.steps.at(-1)?.rimRebuild||this.steps.at(-2)?.method!=='set_axis'))
      throw Error('原就位记录已变化，未替换当前冠');
    const candidate = new CoreClient();
    this.candidate = candidate;
    const steps = restoreRim ? this.steps.slice(0,-2) :
      this.steps.filter(s => !(args.resetFirst && s.method === 'transform_crown'));
    const count = steps.length + (args.resetFirst ? 0 : 1);
    let adopted = false;
    try {
      let result: T | undefined;
      let index = 0;
      for (const step of steps) {
        const {method,args:input} = step;
        progress(method === 'design_crown' ? (input?.fittedTemplate ? '复用匹配模板并检查网格' : '重建基准牙冠') : method === 'shape_crown' ? '恢复形态'
          : method === 'transform_crown' ? '恢复上次就位' : '载入扫描和预备体', ++index, count);
        const value = await candidate.call<T>(method, input);
        if (method === 'design_crown' || method === 'shape_crown') result = value;
      }
      if (!args.resetFirst) {
        progress('重算就位并检查网格', ++index, count);
        result = await candidate.call<T>('transform_crown',args);
      }
      if (!result || this.disposed || candidate.disposed || this.candidate !== candidate) throw new Error('计算已取消');
      if(restoreRim){
        // Recovery is run in a separate worker. Never replace the current
        // design unless the actual pre-change crown and margin are reproduced.
        const old=restoreRim, replay=result;
        const same=(a:ArrayLike<number>,b:ArrayLike<number>)=>{
          if(a.length!==b.length)return false;
          for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
          return true;
        };
        if(!same(old.crown.positions,replay.crown.positions)||!same(old.crown.indices,replay.crown.indices)||
          !same(old.marginPoints,replay.marginPoints)||!same(old.axis,replay.axis))
          throw Error('无法精确恢复优化前的牙冠，已保留当前冠');
      }
      if (protection) {
        const mesh = (result as {crown?:{indices:Uint32Array;positions:Float32Array}}).crown;
        if (!mesh || mesh.positions.length!==3*protection.weights.length ||
            mesh.indices.length!==protection.indices.length ||
            mesh.indices.some((v,i)=>v!==protection.indices[i])) {
          throw Error('就位会改变顶点对应关系。已保留原冠，请先保存草稿并清空保护区。');
        }
        await candidate.call('crown_mask',{op:'set',weights:protection.weights});
        if (this.disposed || candidate.disposed || this.candidate !== candidate) throw new Error('计算已取消');
      }
      this.shutdown(this.worker===this.session?.worker);
      this.worker = candidate.worker;
      this.steps = candidate.steps;
      this.attach();
      adopted = true;
      return result;
    } finally {
      if (!adopted) candidate.dispose();
      this.candidate = undefined;
    }
  }

  cancelPlacement() { this.candidate?.dispose(); }

  private shutdown(keepWorker=false) {
    if (!keepWorker) this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('计算已取消'));
    this.pending.clear();
  }

  dispose() {
    this.disposed = true;
    if (this.session && this.session.worker!==this.worker) this.session.worker.terminate();
    this.session=undefined;
    this.cancelPlacement();
    this.shutdown();
  }
}

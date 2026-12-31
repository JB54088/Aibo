import {make_crown_editor, open_mesh, restore_crown_draft, type CrownEditor} from '../../generated/wasm/aier_core.js';
import type { AiCase } from '../features/cases/aiCase';
import { importedLining } from '../features/cases/importedLining';
import { loadAiContacts } from '../features/inspection/aiContacts';

export type PairInput = {
  bytes: ArrayBuffer;
  format: string;
  tooth: number;
  minimum: number;
  edge: number;
  evidence?: Pick<AiCase,'margin'|'axis'|'preparation'|'segments'>;
  resume?: {data:Uint8Array; history:Uint8Array};
};
export type LiningReport = { innerCount:number; rimCount:number; marginError:number };

// Decode attachments and do the partition/BVH work off the UI thread. Keep
// the original tooth coordinates and triangle order, including on first open.
export async function openPaired(input: PairInput) {
  const {bytes,format,tooth,minimum,edge,evidence,resume}=input;
  const source=open_mesh(new Uint8Array(bytes),format);
  let editor: CrownEditor | undefined;
  let lining:LiningReport|undefined;
  try {
    if(source.component_count!==1)throw Error('双颌关联需要单个连通的牙冠模型');
    editor=make_crown_editor(source);
    if(evidence?.margin && evidence.axis && evidence.preparation && !editor.outer_offset){
      const prep=open_mesh(new Uint8Array(await evidence.preparation.arrayBuffer()),'ply');
      try {
        const snapshot=editor.result();
        try {
          const {inner,innerCount,rimCount,marginError}=importedLining(
            {positions:snapshot.positions(),indices:snapshot.indices()},prep,evidence.margin,evidence.axis,source);
          editor.bind_imported_lining(inner,Float64Array.from(evidence.margin),Float64Array.from(evidence.axis),minimum,edge);
          lining={innerCount,rimCount,marginError};
        } finally { snapshot.free(); }
      } finally { prep.free(); }
    }
    if(resume){
      const restored=restore_crown_draft(resume.data);
      try { restored.restore_case_history(resume.history,editor); }
      catch(e){restored.free();throw e;}
      editor.free();
      editor=restored;
    }
    const contacts=await loadAiContacts(tooth,evidence?.segments ?? [],open_mesh);
    return {editor,lining,contacts};
  } catch(e) {
    editor?.free();
    throw e;
  } finally { source.free(); }
}

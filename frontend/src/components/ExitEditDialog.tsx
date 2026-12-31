import { useLayoutEffect, useRef } from 'react';
import './exitEditDialog.css';

type Props = { cancel:()=>void; confirm:()=>void; busy:boolean; error?:string };

export function ExitEditDialog({cancel,confirm,busy,error}:Props) {
  const ref=useRef<HTMLDialogElement>(null);
  const stay=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    stay.current?.focus({preventScroll:true});
    return ()=>dialog.close();
  },[]);

  return <dialog ref={ref} className="exit-edit" aria-labelledby="exit-edit-title"
    aria-describedby="exit-edit-message" aria-modal="true" aria-busy={busy}
    onKeyDown={e=>e.stopPropagation()} onDrop={e=>{e.preventDefault();e.stopPropagation()}}
    onCancel={e=>{e.preventDefault();if(!busy)cancel()}}>
    <header>
      <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
        <circle cx="13" cy="13" r="12" fill="#5885ff"/>
        <path d="M13 7v7" stroke="#fff" strokeWidth="2.6" strokeLinecap="round"/>
        <circle cx="13" cy="18" r="1.5" fill="#fff"/>
      </svg>
      <h2 id="exit-edit-title">修改结果确认</h2>
      <button type="button" className="exit-edit-close" aria-label="关闭" disabled={busy} onClick={cancel}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3.5 3.5l9 9m0-9-9 9" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
        </svg>
      </button>
    </header>
    <p id="exit-edit-message">当前修改结果未保存，退出后不会保留本次修改。</p>
    {error && <p role="alert">{error}</p>}
    <div className="exit-edit-actions">
      <button ref={stay} type="button" disabled={busy} onClick={cancel}>取消</button>
      <button type="button" className="exit-edit-confirm" disabled={busy} onClick={confirm}>
        {busy?'恢复中…':'确认'}
      </button>
    </div>
  </dialog>;
}

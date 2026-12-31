// A missing hashed chunk must not unmount the live crown or the selected
// scans. Keep the current workbench available for saving and exporting.
function Unavailable({close}: {close:()=>void}) {
  return <div role="alert" className="build-notice">
    牙模窗口加载失败，请保存当前修改并重新打开工作台。
    <a href={location.href} target="_blank" rel="noopener">重新打开</a>
    <button onClick={close}>关闭</button>
  </div>
}

export const loadModelBuilder = () => import('./ModelBuilder').catch(() =>
  ({default:Unavailable, ScanPrint:Unavailable}))

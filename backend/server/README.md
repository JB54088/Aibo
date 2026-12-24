# 服务端预留目录

目前没有独立运行的 HTTP 服务。工作台通过前端的 Web Worker 加载由 [Rust 核心](../core/) 编译出的 WASM。启动工作台只需要前端服务。

如果后续引入服务端 API，服务代码放在本目录，算法代码继续由 `backend/core` 维护。当前调用入口见 [coreClient.ts](../../frontend/src/services/coreClient.ts)。

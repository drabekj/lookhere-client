export * from "./sanitize.js";
export * from "./identity.js";
export { startRecording, recordPage, type LiveRecording, type PageRecordingOptions, type RecordingOptions, type StopResult } from "./session.js";
export { Clock } from "./capture/clock.js";
export { attachConsole } from "./capture/console.js";
export { attachNavigation } from "./capture/navigation.js";
export { attachNetwork, isDroppedHost, type NetworkCapture, type NetworkOptions } from "./capture/network.js";
export { attachActions, type ActionsCapture } from "./capture/actions.js";
export { startVideo, findFfmpeg, jpegSize, type FirstFrame, type Video, type VideoOptions, type VideoResult } from "./capture/video.js";
export {
  annotate,
  ipcRequest,
  mark,
  sessionsDir,
  socketPath,
  type IpcError,
  type IpcRequest,
  type IpcResponse,
} from "./ipc.js";
export { Annotations, resolveSelector, type AnnotateInput } from "./annotate.js";

export {
  axisChipTextColor,
  axisColor,
  axisFillColor,
  AXIS_CHIP_ON_FILL_TEXT,
} from "./colors";
export {
  ACCELEROMETER_UPDATE_INTERVAL_MS,
  PLOT_BIN_MS,
  PLOT_RENDER_INTERVAL_MS,
  PLOT_WINDOW_MS,
  RING_BUFFER_CAPACITY,
  SPACE_HALF_SPAN_G,
  SPACE_TRAIL_MS,
  TRACE_HALF_SPAN_G,
  WEB_SILENT_TIMEOUT_MS,
} from "./constants";
export { binForPlot, selectWindow } from "./downsample";
export {
  GRAVITY_CORNER_HZ,
  GravityFilter,
  removeGravityFromSeries,
} from "./low-pass-filter";
export { RingBuffer } from "./ring-buffer";
export type { AccelerometerVector, AxisKey, SensorSample, SensorView } from "./types";
export {
  useAccelerometerStream,
  type SensorStreamStatus,
  type UseAccelerometerStreamResult,
} from "./use-accelerometer-stream";
export { ChannelLegend } from "./components/ChannelLegend";
export { SpaceView } from "./components/SpaceView";
export { TraceStack } from "./components/TraceStack";
export { ViewSwitch } from "./components/ViewSwitch";
export {
  clamp,
  orient,
  PHONE_EDGES,
  PHONE_HALF,
  phoneCorners,
  projectPoint,
  type PhonePose,
} from "./projection";
export { SpectrumChart } from "./components/SpectrumChart";
export {
  computeResponseSpectrum,
  SPECTRUM_DAMPING,
  SPECTRUM_INTERVAL_MS,
  SPECTRUM_PERIODS_S,
  type ResponseSpectrum,
} from "./response-spectrum";
export { RecordingPanel } from "./components/RecordingPanel";
export { SensorNote } from "./components/SensorNote";
export {
  buildRecordingText,
  RECORDING_DURATIONS_MS,
  recordingFileName,
  summarizeRecording,
  type RecordedSample,
  type RecordingMeta,
  type SensorRecording,
} from "./recording";
export { saveRecordingText } from "./save-recording";

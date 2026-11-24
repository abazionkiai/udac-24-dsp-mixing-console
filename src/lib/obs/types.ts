/** OBS bridge shared types (producer/consumer/status) */

export type BridgeLink = "off" | "connecting" | "open" | "error";

export interface BridgeStatus {
  link: BridgeLink;
  /** true when the bridge has accepted this console as the audio producer */
  producer: boolean;
  /** live OBS browser-source consumers attached to the bridge */
  consumers: number;
  /** OBS Media Source (HTTP MP3) listeners attached to the bridge */
  mp3Listeners: number;
  /** ring-buffer depth in milliseconds at the bridge */
  ringMs: number;
  sampleRate: number | null;
  channels: number | null;
}

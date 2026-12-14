/** The typed bridge between the Electron main process and the UI. */
export interface DetectedAgent {
  key: string;
  displayName: string;
  installed: boolean;
  version?: string;
}

export interface OrhoApi {
  detectAgents(): Promise<DetectedAgent[]>;
}

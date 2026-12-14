import type { OrhoApi } from "../../preload/api";

declare global {
  interface Window {
    orho: OrhoApi;
  }
}

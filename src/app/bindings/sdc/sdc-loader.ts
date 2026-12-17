/**
 * Lazy access to the SDC toolkit so it stays out of the initial bundle (the bindings viewer and
 * sandbox are declared in the root module).
 */
export type SdcToolkit = typeof import('./sdc-toolkit');

let toolkit: Promise<SdcToolkit> | undefined;

export function loadSdcToolkit(): Promise<SdcToolkit> {
  return toolkit ??= import('./sdc-toolkit');
}

import { contextBridge, type IpcRendererEvent, ipcRenderer } from 'electron';

/** Preload de l'indicateur : une seule action exposée (arrêter), plus la réception des informations. */
contextBridge.exposeInMainWorld('indicator', {
  stop: () => ipcRenderer.send('remote:indicator-stop'),
  onInfo: (cb: (info: unknown) => void) => {
    ipcRenderer.on('remote:indicator-info', (_e: IpcRendererEvent, info: unknown) => cb(info));
  },
});

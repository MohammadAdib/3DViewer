// Bridge between the web app and the desktop shell. Exposed as `window.desktop`.
'use strict'

const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  /** Files opened from the OS (double-click, "Open with", second launch): [{ name, data: Uint8Array }] and the model's path, or [] and an error. */
  onOpenFiles: (cb) => ipcRenderer.on('desktop:open-files', (_e, files, error, path) => cb(files, error, path)),
  /** Where a picked or dropped file is on disk ('' if it wasn't read from disk). */
  pathFor: (file) => webUtils.getPathForFile(file),
  /** Opens a model by path (from the Recent list) as if double-clicked; resolves false if it isn't there. */
  openPath: (p) => ipcRenderer.invoke('desktop:open-path', p),
  /** { state: 'ready', version } once an update is downloaded; { state: 'available', version, url } if it must be downloaded by hand. */
  onUpdate: (cb) => ipcRenderer.on('desktop:update', (_e, info) => cb(info)),
  /** Call after registering the handlers above; queued files and update news are delivered then. */
  ready: () => ipcRenderer.send('desktop:ready'),
  restartToUpdate: () => ipcRenderer.send('desktop:restart-to-update'),
})

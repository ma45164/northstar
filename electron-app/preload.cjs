const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("northstarDesktop", {
  openNewWindow: () => ipcRenderer.invoke("northstar:open-new-window"),
});

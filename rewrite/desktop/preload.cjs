const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("chatOllamaDesktop", {
  chooseDirectory: () => ipcRenderer.invoke("choose-directory"),
  openExternal: (url) => ipcRenderer.invoke("open-external", url),
});

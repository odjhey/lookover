import { contextBridge, ipcRenderer } from 'electron'
import type { ReviewAPI, ReviewEvent } from '../shared/model'

const api: ReviewAPI = {
  load: () => ipcRenderer.invoke('review:load'),
  changeWorkspace: (command, revision) => ipcRenderer.invoke('review:change-workspace', command, revision),
  changeTags: command => ipcRenderer.invoke('review:tags', command),
  changeLinks: command => ipcRenderer.invoke('review:links', command),
  writeThread: command => ipcRenderer.invoke('review:thread', command),
  useFindingLink: (findingId, linkId, action) => ipcRenderer.invoke('review:finding-link', findingId, linkId, action),
  exportWorkspaceFile: (scope, includeFindings) => ipcRenderer.invoke('review:workspace-file:export', scope, includeFindings),
  previewImport: () => ipcRenderer.invoke('review:workspace-file:preview'),
  commitImport: (token, destinationFolderId) => ipcRenderer.invoke('review:workspace-file:commit', token, destinationFolderId),
  savePanes: (panes, revision, tiling, newSessionName) => ipcRenderer.invoke('review:panes', panes, revision, tiling, newSessionName),
  saveChrome: chrome => ipcRenderer.invoke('review:chrome', chrome),
  saveTiling: (tiling, revision) => ipcRenderer.invoke('review:tiling', tiling, revision),
  workspaceSize: (width, height) => ipcRenderer.invoke('review:workspace-size', width, height),
  setWorkspaceMode: active => ipcRenderer.invoke('review:workspace-mode', active),
  recordWorkspaceChord: active => ipcRenderer.invoke('review:record-workspace-chord', active),
  associateGuest: (paneId, guestId) => ipcRenderer.invoke('review:associate', paneId, guestId),
  answerHttpAuth: (id, username, password) => ipcRenderer.send('review:answer-http-auth', id, username, password),
  navigatePane: (paneId, guestId, url) => ipcRenderer.invoke('review:navigate-pane', paneId, guestId, url),
  openLink: (paneId, url, action, target) => ipcRenderer.invoke('review:open-link', paneId, url, action, target),
  saveSensitivePaths: paths => ipcRenderer.invoke('review:sensitive', paths),
  capture: (paneId, guestId, selection) => ipcRenderer.invoke('review:capture', paneId, guestId, selection),
  editFinding: (id, note, scope, conflict) => ipcRenderer.invoke('review:edit', id, note, scope, conflict),
  reviewFinding: (id, action, sequence) => ipcRenderer.invoke('review:agent-review-finding', id, action, sequence),
  openAgentLink: link => ipcRenderer.invoke('review:agent-open-link', link),
  agentStatus: () => ipcRenderer.invoke('review:agent-status'),
  agentConfig: approvalId => ipcRenderer.invoke('review:agent-config', approvalId),
  agentCommand: command => ipcRenderer.invoke('review:agent-command', command),
  addGeneralNote: (note, paneId) => ipcRenderer.invoke('review:general', note, paneId),
  deleteFinding: (id, scope) => ipcRenderer.invoke('review:delete', id, scope),
  archiveFindings: (ids, scope) => ipcRenderer.invoke('review:archive', ids, scope),
  archiveAllSent: scope => ipcRenderer.invoke('review:archive-all-sent', scope),
  restoreFindings: (ids, scope) => ipcRenderer.invoke('review:restore', ids, scope),
  deleteArchivedFindings: (ids, scope) => ipcRenderer.invoke('review:delete-archived', ids, scope),
  exportBatch: (ids, scope) => ipcRenderer.invoke('review:export', ids, scope),
  copyForAgent: (ids, scope) => ipcRenderer.invoke('review:copy-agent', ids, scope),
  copyFinding: (id, scope) => ipcRenderer.invoke('review:copy-finding', id, scope),
  onEvent: listener => {
    const handler = (_: Electron.IpcRendererEvent, event: ReviewEvent): void => listener(event)
    ipcRenderer.on('review:event', handler)
    return () => { ipcRenderer.removeListener('review:event', handler) }
  },
  copyExportPath: () => ipcRenderer.invoke('review:copy')
}
contextBridge.exposeInMainWorld('review', api)

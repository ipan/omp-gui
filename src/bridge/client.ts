import { Channel, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AppPreferences, ConnectionToken, FileMetadata, FileRef, GuiAction, GuiEnvelope, PreviewInfo, ProfileSelection, RecentFile, SessionInfo, SessionOptions, SettingRow, SettingWrite, TreeEntry, WorkspaceRoot } from './contract';
export const listSessions = (profile: ProfileSelection) => invoke<SessionInfo[]>('list_sessions', {profile});
export async function subscribeCatalog(receive: (event: GuiEnvelope) => void) { const stream = new Channel<GuiEnvelope>(); stream.onmessage = receive; await invoke('subscribe_catalog', {stream}); return () => { stream.onmessage = () => {}; }; }
export function subscribeSettingsRequests(receive: () => void): Promise<() => void> {
  return listen<void>('open-settings', () => receive(), {target: {kind: 'WebviewWindow', label: 'main'}});
}
export function selectSession(profile: ProfileSelection, path: string, confirmStop: boolean, receive: (event: GuiEnvelope) => void) { const stream = new Channel<GuiEnvelope>(); stream.onmessage = receive; return invoke<ConnectionToken>('select_session', {profile,path,confirmStop,stream}); }
export const pickFolder = () => invoke<string | null>('pick_folder');
export function startFolderSession(profile: ProfileSelection, cwd: string, confirmStop: boolean, receive: (event: GuiEnvelope) => void) { const stream = new Channel<GuiEnvelope>(); stream.onmessage = receive; return invoke<ConnectionToken>('start_folder_session', {profile,cwd,confirmStop,stream}); }
export const dispatchAction = (generation: number, action: GuiAction) => invoke<void>('dispatch_action', {generation,action});
export const sessionOptions = (generation: number) => invoke<SessionOptions>('session_options', {generation});
export const sessionUsage = (generation: number) => invoke<unknown>('session_usage', {generation});
export const listWorkspaceRoots = (generation: number) => invoke<WorkspaceRoot[]>('list_workspace_roots', {generation});
export const listDirectory = (generation: number, directory: FileRef) => invoke<TreeEntry[]>('list_directory', {generation,directory});
export const grantFileAccess = (generation: number) => invoke<WorkspaceRoot | null>('grant_file_access', {generation});
export const resolveFile = (generation: number, path: string) => invoke<FileRef>('resolve_file', {generation,path});
export const getRecentFiles = (generation: number) => invoke<RecentFile[]>('get_recent_files', {generation});
export const getFileMetadata = (generation: number, file: FileRef) => invoke<FileMetadata>('get_file_metadata', {generation,file});

export const openPreview = (generation: number, file: FileRef) => invoke<PreviewInfo>('open_preview', {generation,file});
export const readPreviewChunk = (previewId: string, offset: number, length: number) => invoke<ArrayBuffer>('read_preview_chunk', {previewId,offset,length});
export const closePreview = (previewId: string) => invoke<void>('close_preview', {previewId});
export const openExternal = (generation: number, file: FileRef) => invoke<void>('open_external', {generation,file});
export const openUrl = (url: string) => invoke<void>('open_url', {url});
export const listSettings = (generation: number) => invoke<SettingRow[]>('list_settings', {generation});
export const setSetting = (generation: number, key: string, value: unknown) => invoke<SettingWrite>('set_setting', {generation,key,value});
export const resetSetting = (generation: number, key: string) => invoke<SettingWrite>('reset_setting', {generation,key});
export const readPreferences = () => invoke<AppPreferences>('read_preferences');
export const writePreferences = (preferences: AppPreferences) => invoke<void>('write_preferences', {preferences});
export const backendVersion = () => invoke<{version:string}>('backend_info').then(info => info.version);

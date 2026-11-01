export type ProfileSelection = { name: string | null; sessionRoot: string | null };
export type SessionRef = { path: string; id: string; cwd: string };
export type SessionInfo = SessionRef & { title: string; modifiedMs: number; status: string | null; additionalDirectories: string[]; problem: string | null };
export type ConnectionToken = { generation: number; session: SessionRef | null };
export type GuiEnvelope = { generation: number; sequence: number; type: 'connection' | 'backend' | 'disconnected' | 'catalogChanged' | 'workspaceChanged'; payload: unknown };
export type GuiAction = { type: 'sendPrompt'; requestId: string; text: string } | { type: 'abort' } | { type: 'answerDialog'; requestId: string; answer: unknown } | { type: 'setModel'; provider: string; modelId: string } | { type: 'setThinking'; level: string };
export type WorkspaceRoot = { id: string; path: string; available: boolean };
export type FileRef = { rootId: string; relativePath: string };
export type TreeEntry = { file: FileRef; name: string; kind: 'file' | 'directory' | 'symlink' };
export type RecentFile = { path: string; latestTime: number; order: number; operations: Array<'read' | 'created' | 'edited'>; status: 'available' | 'missing' | 'permissionRequired' };
export type FileMetadata = { name: string; size: number; modifiedMs: number };

export type PreviewInfo = { id: string; name: string; size: number; kind: 'text' | 'markdown' | 'html' | 'pdf' | 'external' | 'binary'; mime: string; modifiedMs: number; assetBase?: string };
export type SettingRow = { key: string; value?: unknown; type: unknown; description: string; redacted: boolean; credential: boolean; globalValue?: unknown; projectValue?: unknown };
export type SettingWrite = { key: string; value: unknown; overriddenBy?: string };
export type AppPreferences = { paneWidths: [number,number,number]; browserMode: 'tree' | 'recent'; profile: ProfileSelection; thinkingVisible: boolean };
export type AppError = { code: string; message: string };
export type SessionOptions = { models: unknown[]; thinkingLevels: string[]; state: Record<string, unknown> };
export const errorText = (error: unknown): string => typeof error === 'string' ? error : error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);

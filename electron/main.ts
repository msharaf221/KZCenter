/**
 * Electron Main Process
 * العملية الرئيسية لتطبيق سطح المكتب
 */

import { app, BrowserWindow, shell, ipcMain, dialog, Notification, session, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { basename, join, resolve, sep } from 'path';
import { pathToFileURL } from 'url';
import { electronApp, optimizer, is } from '@electron-toolkit/utils';
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  renameSync, statSync, unlinkSync, writeFileSync,
} from 'fs';
import { homedir } from 'os';
import { randomBytes } from 'crypto';

// ==================== APP CONFIG ====================

const APP_NAME = 'EduCenter Pro';
const BACKUP_DIR = join(homedir(), 'Documents', 'EduCenter Backups');
const DEFAULT_KEEP_DAYS = 30;
const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
const BACKUP_FILENAME_PATTERN = /^educenter_backup_\d{4}-\d{2}-\d{2}(?:_\d{6}(?:-[0-9a-f]{6})?)?\.json$/;
const APP_INDEX_PATH = join(__dirname, '../dist/index.html');
const APP_INDEX_URL = pathToFileURL(APP_INDEX_PATH).href;

// Ensure backup directory exists safely
try {
  if (!existsSync(BACKUP_DIR)) {
    mkdirSync(BACKUP_DIR, { recursive: true });
  }
} catch (error) {
  console.error('Failed to create backup directory on startup:', error);
}

// ==================== MAIN WINDOW ====================

let mainWindow: BrowserWindow | null = null;

/** The only URL the main frame may ever display (dev renderer or the built file). */
function isAppUrl(url: string): boolean {
  if (!url || url === 'about:blank') return true;
  const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined;
  if (devUrl) {
    try { return new URL(url).origin === new URL(devUrl).origin; } catch { return false; }
  }
  return url === APP_INDEX_URL || url.startsWith(`${APP_INDEX_URL}#`) || url.startsWith(`${APP_INDEX_URL}?`);
}

function guardNavigation(contents: WebContents): void {
  contents.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    // External http(s) links belong in the OS browser, never in-app.
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') void shell.openExternal(url);
    } catch { /* malformed URL: stay put */ }
  });
  contents.on('will-attach-webview', event => event.preventDefault());
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: APP_NAME,
    icon: join(__dirname, '../build/icon.png'),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      // Sandboxed renderer: the preload only uses contextBridge/ipcRenderer,
      // so the renderer process gets no Node.js capabilities at all.
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
    // RTL-friendly defaults
    autoHideMenuBar: true,
    backgroundColor: '#f9fafb',
    show: false, // Show when ready
  });

  guardNavigation(mainWindow.webContents);

  // Open external links in the browser, but only safe schemes.
  // about:blank/empty windows are the in-app print popups — let them open
  // inside, sandboxed and without the preload/IPC bridge.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        },
      };
    }
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    // Only hand http(s) links to the OS (WhatsApp/external sites).
    // Block file:, smb:, custom protocols that could launch executables.
    if (parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Show when ready
  mainWindow.on('ready-to-show', () => {
    mainWindow?.show();
  });

  // نوافذ الطباعة المنبثقة (window.open): لما بتتقفل، النافذة الرئيسية
  // على ويندوز بترجع بحالة فوكس مكسورة (باغ electron#31917/#41603)
  // فقوائم <select> بتفتح وتقفل فوراً. أول ما النافذة الابن تتقفل بنرجّع
  // الفوكس الصح بـ blur + focus.
  mainWindow.webContents.on('did-create-window', (childWindow) => {
    guardNavigation(childWindow.webContents);
    childWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    childWindow.once('closed', () => {
      refocusMainWindow();
      // جرعة تأمين زي بتاعة الـ renderer — بعد شوية مرة كمان.
      setTimeout(() => refocusMainWindow(), 150);
    });
  });

  // Load app
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    void mainWindow.loadFile(APP_INDEX_PATH);
  }
}

// ==================== APP LIFECYCLE ====================

const CONTENT_SECURITY_POLICY = [
  "default-src 'self' file: data: blob:",
  // The single-file build inlines its script; print popups use one inline
  // onload script. No remote script is ever allowed.
  "script-src 'self' file: 'unsafe-inline'",
  "style-src 'self' file: 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' file: data: https://fonts.gstatic.com",
  "img-src 'self' file: data: blob: https:",
  // Supabase (REST + realtime) is the only network destination class.
  "connect-src 'self' file: https: wss:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

app.whenReady().then(() => {
  // Set app user model id for windows
  electronApp.setAppUserModelId('com.educenter.pro');

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [CONTENT_SECURITY_POLICY],
      },
    });
  });
  // No permission (camera/mic/geolocation/notifications via web API) is needed.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  // Default open or close DevTools by F12 in development
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window);
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// ==================== IPC SENDER VALIDATION ====================

/**
 * IPC is accepted only from the main window's main frame showing the app
 * itself — never from print popups, subframes, or a navigated-away page.
 */
function isTrustedSender(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return false;
  return isAppUrl(frame.url);
}
const untrusted = { success: false, error: 'طلب غير موثوق' };

// ==================== IPC HANDLERS - WINDOW ====================

/**
 * استرداد فوكس النافذة (ويندوز)
 *
 * باغ معروف في Electron على ويندوز (electron/electron#31917 و#41603):
 * بعد أي نافذة نظام أصلية (alert/confirm، حوار الطباعة، حوار اختيار
 * الملفات، نافذة منبثقة بتتقفل)، النافذة الرئيسية ما بتستردش حالة
 * الفوكس صح — فقوائم `<select>` المنسدلة بتفتح وتقفل فوراً لوحدها
 * والحقول ممكن تبطل تستجيب.
 * `blur()` ورا `focus()` بيرجّع حالة الفوكس الصحيحة من غير إعادة تشغيل.
 */
function refocusMainWindow(): void {
  if (process.platform !== 'win32') return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.blur();
  mainWindow.focus();
}

ipcMain.on('window:refocus', (event) => {
  if (isTrustedSender(event)) refocusMainWindow();
});

// ==================== PATH SAFETY ====================

/**
 * Renderer-supplied backup paths must stay inside BACKUP_DIR after symlink
 * resolution (realpath), be regular files, and carry a backup filename.
 * Without this a compromised renderer could read/delete arbitrary files —
 * or follow a symlink planted in the backup folder out of it.
 */
function resolveBackupPath(filepath: unknown): string | null {
  if (!filepath || typeof filepath !== 'string') return null;
  if (!BACKUP_FILENAME_PATTERN.test(basename(filepath))) return null;
  try {
    const dir = realpathSync(BACKUP_DIR);
    const real = realpathSync(resolve(filepath));
    if (!real.startsWith(dir + sep)) return null;
    if (!lstatSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

function validateBackupPayload(data: unknown): { ok: true; json: string } | { ok: false; error: string } {
  if (typeof data !== 'string' || !data) return { ok: false, error: 'بيانات النسخة الاحتياطية غير صالحة' };
  if (Buffer.byteLength(data, 'utf-8') > MAX_BACKUP_BYTES) return { ok: false, error: 'حجم النسخة الاحتياطية أكبر من الحد المسموح' };
  let parsed: unknown;
  try { parsed = JSON.parse(data); } catch { return { ok: false, error: 'بيانات النسخة الاحتياطية ليست JSON صالحاً' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'شكل النسخة الاحتياطية غير صالح' };
  }
  const record = parsed as Record<string, unknown>;
  for (const table of ['students', 'teachers', 'courses', 'groups']) {
    if (!Array.isArray(record[table])) return { ok: false, error: `شكل النسخة الاحتياطية غير صالح: ${table}` };
  }
  return { ok: true, json: data };
}

function normalizeKeepDays(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 365
    ? value
    : DEFAULT_KEEP_DAYS;
}

// ==================== IPC HANDLERS - BACKUP SYSTEM ====================

/**
 * حفظ نسخة احتياطية على الجهاز. كل حفظ ملف جديد بتوقيت وسuffix عشوائي —
 * نسخة الصبح لا تُستبدل بنسخة آخر النهار — والكتابة ذرية (tmp ثم rename).
 */
ipcMain.handle('backup:save-local', async (event, data: unknown, keepDays?: unknown) => {
  if (!isTrustedSender(event)) return untrusted;
  try {
    const validated = validateBackupPayload(data);
    if (!validated.ok) return { success: false, error: validated.error };
    mkdirSync(BACKUP_DIR, { recursive: true });
    const now = new Date();
    const date = now.toISOString().split('T')[0];
    const time = now.toTimeString().slice(0, 8).replace(/:/g, '');
    const filename = `educenter_backup_${date}_${time}-${randomBytes(3).toString('hex')}.json`;
    const filepath = join(BACKUP_DIR, filename);
    const tempPath = join(BACKUP_DIR, `.tmp-${randomBytes(6).toString('hex')}`);
    writeFileSync(tempPath, validated.json, { encoding: 'utf-8', flag: 'wx' });
    renameSync(tempPath, filepath);

    cleanOldBackups(normalizeKeepDays(keepDays));

    return { success: true, path: filepath, filename };
  } catch (error) {
    console.error('Local backup failed:', error);
    return { success: false, error: String(error) };
  }
});

/**
 * استعادة نسخة احتياطية من الجهاز
 */
ipcMain.handle('backup:restore-local', async (event, filepath?: unknown) => {
  if (!isTrustedSender(event)) return untrusted;
  try {
    let selectedPath = filepath !== undefined && filepath !== null && filepath !== ''
      ? resolveBackupPath(filepath)
      : undefined;
    if (filepath && !selectedPath) {
      return { success: false, error: 'مسار الملف غير مسموح — النسخ الاحتياطية في مجلد النسخ فقط' };
    }

    if (!selectedPath) {
      const result = await dialog.showOpenDialog(mainWindow!, {
        title: 'اختر ملف النسخة الاحتياطية',
        defaultPath: BACKUP_DIR,
        filters: [{ name: 'JSON Files', extensions: ['json'] }],
        properties: ['openFile'],
      });

      // حوار الملفات الأصلي بيكسر حالة الفوكس على ويندوز (زي alert/confirm)
      // — بنرجّعها فوراً بعد ما الحوار يتقفل (إلغاء أو اختيار).
      refocusMainWindow();

      if (result.canceled || !result.filePaths[0]) {
        return { success: false, error: 'تم الإلغاء' };
      }
      // A path the user picked in the native dialog may live outside the
      // backup folder, but it must still be a regular .json file within
      // the size cap — symlinks are resolved before reading.
      const picked = result.filePaths[0];
      if (!picked.toLowerCase().endsWith('.json')) {
        return { success: false, error: 'اختر ملف نسخة احتياطية بصيغة JSON' };
      }
      selectedPath = realpathSync(picked);
      if (!lstatSync(selectedPath).isFile()) {
        return { success: false, error: 'المسار المختار ليس ملفاً' };
      }
    }

    if (statSync(selectedPath).size > MAX_BACKUP_BYTES) {
      return { success: false, error: 'حجم ملف النسخة الاحتياطية أكبر من الحد المسموح' };
    }
    const data = readFileSync(selectedPath, 'utf-8');
    const validated = validateBackupPayload(data);
    if (!validated.ok) return { success: false, error: validated.error };

    return { success: true, data };
  } catch (error) {
    console.error('Restore failed:', error);
    return { success: false, error: String(error) };
  }
});

/**
 * جلب قائمة النسخ الاحتياطية المحلية
 */
ipcMain.handle('backup:list-local', async (event) => {
  if (!isTrustedSender(event)) return { ...untrusted, backups: [] };
  try {
    if (!existsSync(BACKUP_DIR)) {
      return { success: true, backups: [] };
    }

    const files = readdirSync(BACKUP_DIR)
      .filter(f => BACKUP_FILENAME_PATTERN.test(f))
      .flatMap(f => {
        const filepath = join(BACKUP_DIR, f);
        try {
          // Skip symlinks and anything that is not a plain regular file.
          if (!lstatSync(filepath).isFile()) return [];
          const stats = statSync(filepath);
          return [{
            filename: f,
            path: filepath,
            size: stats.size,
            createdAt: stats.birthtime.toISOString(),
            modifiedAt: stats.mtime.toISOString(),
          }];
        } catch { return []; }
      })
      .sort((a, b) => new Date(b.modifiedAt).getTime() - new Date(a.modifiedAt).getTime());

    return { success: true, backups: files };
  } catch (error) {
    return { success: false, error: String(error), backups: [] };
  }
});

/**
 * حذف نسخة احتياطية
 */
ipcMain.handle('backup:delete-local', async (event, filepath: unknown) => {
  if (!isTrustedSender(event)) return untrusted;
  try {
    const safePath = resolveBackupPath(filepath);
    if (!safePath) {
      return { success: false, error: 'مسار الملف غير مسموح — النسخ الاحتياطية في مجلد النسخ فقط' };
    }
    unlinkSync(safePath);
    return { success: true };
  } catch (error) {
    return { success: false, error: String(error) };
  }
});

/**
 * فتح مجلد النسخ الاحتياطية
 */
ipcMain.handle('backup:open-folder', async (event) => {
  if (!isTrustedSender(event)) return untrusted;
  try {
    mkdirSync(BACKUP_DIR, { recursive: true });
    const error = await shell.openPath(BACKUP_DIR);
    return error ? { success: false, error } : { success: true };
  } catch (error) {
    return { success: false, error: String(error) };
  }
});

/**
 * جلب مسار مجلد النسخ الاحتياطية
 */
ipcMain.handle('backup:get-path', async (event) => {
  if (!isTrustedSender(event)) return untrusted;
  return { path: BACKUP_DIR };
});

/**
 * عرض إشعار نظام
 */
ipcMain.handle('system:notify', async (event, title: unknown, body: unknown) => {
  if (!isTrustedSender(event)) return untrusted;
  try {
    if (typeof title !== 'string' || typeof body !== 'string' || title.length > 200 || body.length > 1000) {
      return { success: false, error: 'نص الإشعار غير صالح' };
    }
    if (Notification.isSupported()) {
      new Notification({ title, body, icon: join(__dirname, '../build/icon.png') }).show();
    }
    return { success: true };
  } catch (error) {
    return { success: false, error: String(error) };
  }
});

/**
 * جلب معلومات التطبيق
 */
ipcMain.handle('app:info', async (event) => {
  if (!isTrustedSender(event)) return untrusted;
  return {
    version: app.getVersion(),
    name: app.getName(),
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    backupDir: BACKUP_DIR,
  };
});

// ==================== HELPER FUNCTIONS ====================

/**
 * حذف النسخ الاحتياطية الأقدم من keepDays (إعداد المستخدم، لا رقم ثابت).
 * أحدث نسخة لا تُحذف أبداً مهما كان عمرها.
 */
function cleanOldBackups(keepDays: number): void {
  try {
    if (!existsSync(BACKUP_DIR)) return;

    const files = readdirSync(BACKUP_DIR)
      .filter(f => BACKUP_FILENAME_PATTERN.test(f))
      .flatMap(f => {
        const filepath = join(BACKUP_DIR, f);
        try {
          if (!lstatSync(filepath).isFile()) return [];
          return [{ filepath, mtime: statSync(filepath).mtime }];
        } catch { return []; }
      })
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());

    const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
    for (const file of files.slice(1)) {
      if (file.mtime.getTime() < cutoff) {
        unlinkSync(file.filepath);
        console.log(`Deleted old backup: ${basename(file.filepath)}`);
      }
    }
  } catch (error) {
    console.error('Failed to clean old backups:', error);
  }
}

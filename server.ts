import express from 'express';
import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import { DEFAULT_SETTINGS, parseVlessUri, type ModuleSettings } from './src/lib/vless.ts';

const ROOT_DIR = path.resolve(process.cwd());
const MODULE_SRC_DIR = path.join(ROOT_DIR, 'module-src');
const MODULE_BINS_DIR = path.join(ROOT_DIR, 'module-bins');

const EXECUTABLE_PATHS = new Set([
  'service.sh',
  'uninstall.sh',
  'customize.sh',
  'action.sh',
  'hotinstall.sh',
  'META-INF/com/google/android/update-binary',
  'bin/xray',
  'bin/curl',
]);

function walkFiles(dir: string, base = ''): Array<{ relPath: string; absPath: string; size: number }> {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results: Array<{ relPath: string; absPath: string; size: number }> = [];
  for (const entry of entries) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(abs, rel));
    } else if (entry.isFile()) {
      const stat = fs.statSync(abs);
      results.push({ relPath: rel, absPath: abs, size: stat.size });
    }
  }
  return results;
}

function isExecutable(relPath: string): boolean {
  return EXECUTABLE_PATHS.has(relPath) || relPath.startsWith('scripts/') || relPath.endsWith('.sh');
}

function getModuleVersion(): string {
  try {
    const prop = fs.readFileSync(path.join(MODULE_SRC_DIR, 'module.prop'), 'utf8');
    const match = prop.match(/^version=(.+)$/m);
    if (match?.[1]) return match[1].trim();
  } catch {
    // fallback
  }
  return 'v1.0.3';
}

function getNextPatchVersion(ver: string): string {
  const m = ver.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!m) return 'v1.0.4';
  return `v${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

async function buildFlashableZip(options?: {
  vlessUri?: string;
  settings?: Partial<ModuleSettings>;
}): Promise<Buffer> {
  const zip = new JSZip();

  let customConfigJson: string | null = null;
  let customProfilesJson: string | null = null;

  if (options?.vlessUri && options.vlessUri.trim()) {
    const parsed = parseVlessUri(options.vlessUri.trim());
    customConfigJson = JSON.stringify(parsed.config, null, 2) + '\n';
    customProfilesJson = JSON.stringify(
      {
        activeId: parsed.id,
        profiles: [
          {
            id: parsed.id,
            name: parsed.name,
            host: parsed.host,
            port: parsed.port,
            network: parsed.network,
            security: parsed.security,
            uri: parsed.uri,
            config: parsed.config,
            pingMs: null,
          },
        ],
      },
      null,
      2
    ) + '\n';
  }

  const mergedSettings: ModuleSettings = {
    ...DEFAULT_SETTINGS,
    ...(options?.settings || {}),
  };

  const srcFiles = walkFiles(MODULE_SRC_DIR);
  for (const file of srcFiles) {
    if (file.relPath === 'config/default_config.json' && customConfigJson) {
      zip.file(file.relPath, customConfigJson, { unixPermissions: 0o644 });
    } else if (file.relPath === 'config/default_settings.json') {
      zip.file(file.relPath, JSON.stringify(mergedSettings, null, 2) + '\n', { unixPermissions: 0o644 });
    } else {
      const content = fs.readFileSync(file.absPath);
      zip.file(file.relPath, content, {
        unixPermissions: isExecutable(file.relPath) ? 0o755 : 0o644,
      });
    }
  }

  if (customProfilesJson) {
    zip.file('config/default_profiles.json', customProfilesJson, { unixPermissions: 0o644 });
  }

  const binFiles = walkFiles(MODULE_BINS_DIR);
  for (const file of binFiles) {
    const relPath = `bin/${file.relPath}`;
    const content = fs.readFileSync(file.absPath);
    zip.file(relPath, content, {
      unixPermissions: file.relPath === 'xray' || file.relPath === 'curl' ? 0o755 : 0o644,
    });
  }

  return zip.generateAsync({
    type: 'nodebuffer',
    platform: 'UNIX',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/module-info', (_req, res) => {
    const srcFiles = walkFiles(MODULE_SRC_DIR).map((f) => ({
      path: f.relPath,
      size: f.size,
      executable: isExecutable(f.relPath),
    }));
    const binFiles = walkFiles(MODULE_BINS_DIR).map((f) => ({
      path: `bin/${f.relPath}`,
      size: f.size,
      executable: f.relPath === 'xray' || f.relPath === 'curl',
    }));

    const files = [...srcFiles, ...binFiles].sort((a, b) => a.path.localeCompare(b.path));
    const totalRawBytes = files.reduce((acc, f) => acc + f.size, 0);

    const currentVersion = getModuleVersion();
    res.json({
      id: 'netmodsu',
      name: 'NETMODsu',
      version: currentVersion,
      nextVersion: getNextPatchVersion(currentVersion),
      arch: 'arm64-v8a',
      xrayVersion: 'v26.12.22',
      curlVersion: '8.24.0',
      totalRawBytes,
      files,
    });
  });

  app.get('/api/module-file', (req, res) => {
    const rel = String(req.query.path || '');
    if (!rel || rel.includes('..') || rel.startsWith('/')) {
      res.status(400).json({ error: 'Invalid file path' });
      return;
    }
    const target = path.resolve(MODULE_SRC_DIR, rel);
    if (!target.startsWith(MODULE_SRC_DIR + path.sep) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    const stat = fs.statSync(target);
    if (!stat.isFile() || stat.size > 256 * 1024) {
      res.status(400).json({ error: 'File not inspectable' });
      return;
    }
    res.type('text/plain').send(fs.readFileSync(target, 'utf8'));
  });

  app.get('/api/download-zip', async (_req, res) => {
    try {
      const buf = await buildFlashableZip();
      const ver = getModuleVersion();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="NETMODsu-KSU-${ver}.zip"`);
      res.setHeader('Content-Length', buf.length);
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build ZIP' });
    }
  });

  app.post('/api/build-zip', async (req, res) => {
    try {
      const { vlessUri, settings } = req.body || {};
      const buf = await buildFlashableZip({ vlessUri, settings });
      const ver = getModuleVersion();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="NETMODsu-KSU-${ver}.zip"`);
      res.setHeader('Content-Length', buf.length);
      res.send(buf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid configuration' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('/{*path}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NETMODsu Studio listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();

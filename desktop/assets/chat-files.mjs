import { constants, promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const lifetime = 24 * 60 * 60 * 1000;

async function expire(folder) {
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    if (!entry.isFile() || !/^\d+-[a-zA-Z0-9_.-]+$/.test(entry.name)) continue;
    await fs.unlink(path.join(folder, entry.name));
  }
  await fs.rmdir(folder);
}

export async function storeChatFiles(req, res, projectRoot) {
  const scope = createHash('sha256').update(JSON.stringify([req.user.id, projectRoot])).digest('hex');
  const root = path.join(os.tmpdir(), 'clay-chat-files', scope);
  let folder;
  try {
    if (!projectRoot) return res.status(404).json({ error: 'Project not found.' });
    if (!req.files.length || req.files.length > 5 || req.files.some(file => !file.size || file.size > 50 * 1024 * 1024)) return res.status(400).json({ error: 'Attach up to five non-empty files of 50 MB each.' });
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^batch-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
      const old = path.join(root, entry.name);
      const stat = await fs.lstat(old).catch(() => null);
      if (stat?.isDirectory() && Date.now() - stat.mtimeMs > lifetime) await expire(old).catch(() => {});
    }
    folder = await fs.mkdtemp(path.join(root, 'batch-'));
    const files = [];
    for (const [index, file] of req.files.entries()) {
      const name = path.basename(file.originalname).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(-100).replace(/\.+$/, '') || 'file';
      const target = path.join(folder, `${index + 1}-${name}`);
      await fs.copyFile(file.path, target, constants.COPYFILE_EXCL);
      files.push({ path: target, size: file.size });
    }
    if (res.destroyed) return await expire(folder);
    setTimeout(() => expire(folder).catch(() => {}), lifetime).unref();
    res.json({ files });
  } catch (error) {
    if (folder) await expire(folder).catch(() => {});
    if (!res.destroyed) res.status(500).json({ error: 'Could not save the attachments.' });
  } finally {
    await Promise.all(req.files.map(file => fs.unlink(file.path).catch(() => {})));
  }
}

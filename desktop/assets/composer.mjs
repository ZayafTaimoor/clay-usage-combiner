const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml']);
const isImage = file => imageTypes.has(file.type);

export function useFiles(React, request, project, session, provider) {
  const [files, setFiles] = React.useState([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const pending = React.useRef(null);

  React.useLayoutEffect(() => {
    setFiles([]);
    setError('');
    setBusy(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [project, session]);

  function add(incoming, rejected = []) {
    if (pending.current) return;
    const accepted = [];
    const errors = rejected.length ? ['Could not read the selected file.'] : [];
    for (const file of incoming) {
      const limit = isImage(file) ? 5 : 50;
      if (files.length + accepted.length >= 5) {
        errors.push('Attach up to 5 files at once.');
        break;
      }
      if (!file.size) errors.push(`${file.name} is empty.`);
      else if (file.size > limit * 1024 * 1024) errors.push(`${file.name} exceeds ${limit} MB.`);
      else accepted.push(file);
    }
    setError(errors.join(' '));
    if (accepted.length) setFiles(previous => [...previous, ...accepted].slice(0, 5));
  }

  function paste(event) {
    const data = event.clipboardData;
    const items = data.files.length ? [...data.files] : [...data.items].map(item => item.getAsFile()).filter(Boolean);
    if (!items.length) return;
    event.preventDefault();
    add(items);
  }

  async function upload(command) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    const timer = setTimeout(() => controller.abort(), 60000);
    async function post(endpoint, field, batch) {
      const body = new FormData();
      for (const file of batch) body.append(field, file);
      const response = await request(`/api/projects/${encodeURIComponent(project)}/${endpoint}`, {
        method: 'POST', body, signal: controller.signal
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Upload failed.');
      if (result[field]?.length !== batch.length) throw new Error('Not all files were received.');
      return result[field];
    }
    try {
      const pictures = files.filter(file => provider === 'claude' && isImage(file));
      const documents = files.filter(file => !pictures.includes(file));
      const images = pictures.length ? await post('upload-images', 'images', pictures) : [];
      if (documents.length) {
        const stored = await post('files/upload?attachment=1', 'files', documents);
        command += '\n\n[Attached files]\n' + stored.map(item => JSON.stringify(item.path)).join('\n');
      }
      if (!window.clayChatReady()) throw new Error('Chat disconnected.');
      if (!controller.signal.aborted) return { command, images };
    } catch (err) {
      if (pending.current === controller) {
        const reason = controller.signal.aborted ? 'Upload timed out.' : err.message;
        setError(`${reason} Your draft is saved. Send again to retry.`);
      }
    } finally {
      clearTimeout(timer);
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return { files, setFiles, busy, error, setError, add, paste, upload };
}

export function FileChip({ react, jsx, file, remove, busy }) {
  const [url, setUrl] = react.useState();
  react.useEffect(() => {
    if (!isImage(file)) return;
    const preview = URL.createObjectURL(file);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [file]);
  const size = file.size < 1048576 ? `${Math.ceil(file.size / 1024)} KB` : `${(file.size / 1048576).toFixed(1)} MB`;
  return jsx.jsxs('div', { className: 'clay-chip', children: [
    isImage(file) && url && jsx.jsx('img', { src: url, alt: '' }),
    jsx.jsxs('div', { children: [jsx.jsx('span', { title: file.name, children: file.name }), jsx.jsx('small', { children: size })] }),
    jsx.jsx('button', { type: 'button', disabled: busy, onClick: remove, 'aria-label': `Remove ${file.name}`, children: '×' })
  ] });
}

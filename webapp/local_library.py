"""Explicitly configured source directories; never accept a browser-supplied path."""
import hashlib
from pathlib import Path


class LocalLibrary:
    def __init__(self, directories=()):
        self.roots = tuple(dict.fromkeys(Path(p).expanduser().resolve() for p in directories))

    def files(self):
        found = {}
        for root in self.roots:
            if not root.is_dir():
                continue
            for entry in root.iterdir():
                path = entry.resolve()
                if path.parent != root or path.suffix.lower() not in ('.epub', '.pdf') or not path.is_file():
                    continue
                key = hashlib.sha256(str(path).encode('utf-8')).hexdigest()
                found[key] = path
        return found

    def selected(self, file_id):
        path = self.files().get(file_id)
        if path is None:
            raise ValueError('文件不存在或不在允许的导入目录中，请刷新文件列表')
        return path

    def matching(self, uploaded):
        """Only reuse same-name files with identical bytes, never names alone."""
        candidates = [p for p in self.files().values()
                      if p.name == uploaded.name and p.stat().st_size == uploaded.stat().st_size]
        if not candidates:
            return None
        def digest(path):
            with path.open('rb') as stream:
                value = hashlib.sha256()
                for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                    value.update(chunk)
                return value.digest()
        expected = digest(uploaded)
        return next((p for p in candidates if digest(p) == expected), None)

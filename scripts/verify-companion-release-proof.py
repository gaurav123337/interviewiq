"""Read exactly one small JSON member from stdin; never extract an Actions archive."""
import io
import stat
import sys
import zipfile

archive = sys.stdin.buffer.read(65537)
if len(archive) > 65536:
    sys.exit(1)
with zipfile.ZipFile(io.BytesIO(archive)) as proof:
    entries = proof.infolist()
    if len(entries) != 1:
        sys.exit(1)
    entry = entries[0]
    if (entry.orig_filename != 'companion-release.json' or not 0 < entry.file_size <= 16384
            or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG)
            or entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED) or entry.flag_bits & 1):
        sys.exit(1)
    with proof.open(entry) as member:
        data = member.read(16385)
    if len(data) != entry.file_size:
        sys.exit(1)
    sys.stdout.buffer.write(data)

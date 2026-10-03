# Local secrets and private documents

Keep runtime credentials in backend/.env and uploaded identity documents outside Git. Use backend/.env.example as a template and configure unique values locally. Never commit database passwords, JWT signing secrets, provider credentials, identity documents, generated QA logs, or local backups.

This repository's history was rewritten to remove previously tracked sensitive files. Existing clones must be replaced with a fresh clone, or carefully rebased onto the cleaned history. Do not merge or push old branches, backup refs, or repository bundles.

Rotate exposed credentials with their issuing service. Changing repository history does not invalidate credentials or remove copies in forks, downloads, or GitHub caches.

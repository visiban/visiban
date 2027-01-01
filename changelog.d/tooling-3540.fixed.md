A merge request that edits only a docs page, the Helm chart or another file outside `backend/` now runs the backend tests that read it, in a new `backend-repo-files` job (#3540).

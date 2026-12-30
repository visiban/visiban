"""Clear the variables named in repo-git-env.txt from os.environ.

Ported from macrodream/blueprint. Call clear_git_env() first thing inside a script's
self-test, before its first git command, and nowhere else: a real run keeps its environment.
Raises if the list is missing or empty, so a self-test never runs unprotected.
"""
import os

LIST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo-git-env.txt")


def repo_git_env():
    with open(LIST, encoding="utf-8") as f:
        names = [line.strip() for line in f if line.startswith("GIT_")]
    if "GIT_DIR" not in names:
        raise RuntimeError("no GIT_DIR in " + LIST)
    return names


def clear_git_env():
    for name in repo_git_env():
        os.environ.pop(name, None)

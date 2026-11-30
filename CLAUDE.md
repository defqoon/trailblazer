# Trailblazer

Personal trail-training platform on Cloudflare (see README.md for architecture, setup, migrations and infra).

## Git: never push to `main`

All changes go through a branch and a pull request. Follow the `git-workflow` skill (`.claude/skills/git-workflow/SKILL.md`)
for branch naming, commits, verification and the PR description template. Never commit or push to `main`, and don't merge
PRs unless asked. Before pushing to an existing feature branch, always verify its PR is still open (`gh pr list --head <branch> --state open`); if it was merged or closed, fetch `origin/main` and open a new branch + PR from `origin/main`.

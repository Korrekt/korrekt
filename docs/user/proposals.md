# Contributing to a project

You do not need write access, and you do not need to fork. Clone, commit, push to
your own proposal branch, open a pull request.

## The flow

```sh
git clone https://HOST/OWNER/REPO.git
cd REPO
git checkout -b fix-the-thing
# … work …
git push origin fix-the-thing:refs/heads/pr/YOURNAME/fix-the-thing
```

Pushing to `refs/heads/pr/<you>/<name>` creates a **draft** pull request. Fill it
in, then mark it ready for review — that is when reviewers are requested.

If you set it up once, it is shorter:

```sh
git config --add remote.origin.push refs/heads/*:refs/heads/pr/YOURNAME/*
git push
```

## The rules

- Proposals live under `pr/<your-handle>/` and are ordinary branches: fetch them,
  check them out, rebase them as usual.
- You may push to your own proposal branches. Maintainers may push to them too, to
  fix a typo or rebase; that is normal and shows in the branch history.
- Ten open proposals per repository. A branch with no open pull request and no
  activity for 90 days is deleted.
- Closing a pull request deletes its branch, and so does merging. Push again to start
  over; the closed conversation stays.
- A repository can switch contributions off. If it has, ask for access instead.

## Reviews

Approval requirements are per path: a change to `frontend/` may need one frontend
reviewer and one lead, while `factory/` may need three from its own team and
nothing else. The pull request tells you what is missing.

If you are eligible for more than one requirement, you choose **Approving as …**.
One approval satisfies one requirement; a person cannot satisfy two with one
click.

## Merging

Squash only. The target branch must be an ancestor of your head — if it is not,
update your branch and push again rather than expecting a silent rebase.

## What you cannot do

- Push to a protected branch.
- Create a repository by pushing.
- Read a private repository you have not been granted.

## Drafts

The first push creates the pull request as a **draft**, one per branch. Drafts request
no reviewers and no approval requirement applies. Mark it ready when it is worth
someone's attention — the author or a maintainer can do it, and later pushes never
reset it.

## What the repository decides

Two settings belong to the repository, not to you: whether outside contributions are
accepted at all, and the per-person quota. If contributions are off, ask for access
instead of pushing.

## What maintainers can do to your branch

Push to it. A maintainer fixing a typo or rebasing your branch is normal, and it shows
in the branch history and the audit log. You keep ownership of the pull request.

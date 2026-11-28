# Repositories

A repository is a Git repository plus the things a forge adds around it: settings,
visibility, issues, pull requests, releases and policy.

## Finding one

The instance home lists what you can read. Visibility decides who that is:

- **public** — anyone, including people who are not signed in
- **internal** — anyone with an account here
- **organisation** — members of the owning organisation
- **private** — the people and teams it was granted to

The owner is always a member of its repository, at every rung: a repository under your
own handle is yours to read, write and administer, whether or not a group exists with
that name. A new repository under a person starts **private**; under a group it starts
**organisation**, since that rung names the group that owns it.

An `organisation` repository is reported as `private` over the API, because GitHub
has no fourth level and a client that guessed would be wrong either way.

## Cloning

```sh
git clone https://HOST/OWNER/REPO.git
```

HTTPS only: there is no SSH transport. Authentication is your token:

```sh
git clone https://TOKEN@HOST/OWNER/REPO.git
```

Credentials are cached per host, so `git config credential.helper store` or your
editor's credential store keeps it out of shell history.

## Files, history and blame

Each repository has a file browser with a path bar, blame that groups by commit,
unified diffs, and a History tab for the ref's commits. There is no
path-filtered history — the substrate has no commit query that takes a path — so a
file's own answer is **Last touched**: the distinct commits blame attributes to it,
newest first. All of it is the API rendered:
`GET /repos/{o}/{r}/contents/…`, `/commits`, `/blame/{ref}/…`.

## Branches and tags

Branches and tags are listed with the head commit's short id, whether they are the
default and whether they are protected; a proposal branch also names its owner and pull
request. Ahead/behind is not a column — **Compare** opens the diff that answers it. Deleting
a branch is a settings action, not a push.

## Creating a repository

Creation is explicit. A push cannot create one — an unknown remote answers
"not found" — because otherwise anyone who can reach the Git port could mint
repositories.

You can create under your own handle without belonging to any group, and the repository
is yours: private by default, widenable to internal or public, and administrative through
its settings page.

## Icon

A repository can carry its own icon — the picture beside its name in the repository list,
on its page and in the masthead's repository switch. An owner or admin uploads one under
**Settings → General → Repository icon**; the instance squares it and stores a 256×256
JPEG beside the avatars it already keeps for people and groups. The same card removes it,
and every surface goes back to the mark the repository had before.

## Releases

A release is a tag plus notes plus assets. Assets are stored on the instance's data
volume and served by the instance, so every replica that serves downloads must mount
that volume.

## Mirroring

A repository can mirror in either direction:

- **pull** — fetch from a remote on demand or on a schedule
- **push** — send selected refs to a remote, without force by default

A pull mirror adopts its upstream's default branch when this repository does not have it:
`main`, `master`, or the only branch the upstream brought. When the upstream has several branches
and none of them is `main` or `master`, nothing says which one is its default, and the default
branch cannot be changed after the repository exists — the mirror's last fetch says why a clone
is empty rather than leaving the empty repository unexplained.

Mirroring to GitHub from a Korrekt master is a supported arrangement.

## Collaborators

A repository is reachable by the group that owns it and by any team granted access. One
person can also be given a role on one repository: **Settings → Access** lists those
grants, adds one by login and removes one. Read may clone and comment, write may push and
merge, and admin may also change settings and hand out access. A grant adds to what groups
and teams give somebody; removing it leaves those alone.

## Downloading an archive

The Clone menu offers **Download ZIP** for the branch or tag you are looking at, and the
API answers `zipball` and `tarball` for any ref. An archive is built by Korrekt from the
tree, so a repository with more than 50,000 files or an archive larger than 128 MiB is
refused with a sentence saying to clone instead.

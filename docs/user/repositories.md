# Repositories

A repository is a Git repository plus the things a forge adds around it: settings,
visibility, issues, pull requests, releases and policy.

## Finding one

The instance home lists what you can read. Visibility decides who that is:

- **public** — anyone, including people who are not signed in
- **internal** — anyone with an account here
- **organisation** — members of the owning organisation
- **private** — the people and teams it was granted to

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

Each repository has a file browser with a path bar, per-file history, blame that
groups by commit, and side-by-side or unified diffs. All of it is the API rendered:
`GET /repos/{o}/{r}/contents/…`, `/commits`, `/git/blame/…`.

## Branches and tags

Branches and tags are listed with their last commit, ahead/behind counts against
the default branch, and whether they are protected. Deleting a branch is a settings
action, not a push.

## Creating a repository

Creation is explicit. A push cannot create one — an unknown remote answers
"not found" — because otherwise anyone who can reach the Git port could mint
repositories.

## Releases

A release is a tag plus notes plus assets. Assets are stored in object storage and
served by the instance, so any replica can serve any download.

## Mirroring

A repository can mirror in either direction:

- **pull** — fetch from a remote on demand or on a schedule
- **push** — send selected refs to a remote, without force by default

Mirroring to GitHub from a Korrekt master is a supported arrangement.

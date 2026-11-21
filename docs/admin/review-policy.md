# Review policy

Approval requirements are repository settings. They are rows in the store, edited
in the repository's settings page or through the API, and validated when saved.
There is no file in the repository that could disagree with them.

## Three kinds of requirement

**Floor.** A number of approvals every pull request needs, whatever it touches.
The floor shares the same approvals as everything else: two approvals that satisfy
two path requirements also satisfy a floor of two.

**Fallback.** Applies only when no path rule matches the changed files. This is how
"anything not claimed by a team needs a frontend reviewer" is expressed without
affecting paths that have their own rules.

**Path rules.** Every rule whose path pattern matches the changed file applies,
broad to specific. A rule names an approver set (users and teams), a count, and
optionally `optional`.

```
floor:    2 approvals
fallback: 1 × Frontend

tofu/frontend/           1 × (Frontend or ProjectLead)
tofu/backend/            1 × Backend, 1 × ProjectLead
tofu/backend/            1 × InfoSec                      (optional)
tofu/backend/firewall/   1 × InfoSec
tofu/ca/                 3 × ProjectLead                  (exclusive)
```

A change to `tofu/backend/firewall/` needs Backend, ProjectLead and InfoSec, and
one of those approvals can also count toward the floor. A change to `tofu/ca/`
needs three ProjectLead approvals and nothing else, because the rule is exclusive.

## Who can approve

Anyone the rule names, with or without write access. Approving never confers the
ability to merge, which is what lets a security reviewer sign off on a change
without being able to land it.

A person eligible for several requirements chooses which one their approval
satisfies; one approval satisfies one requirement.

## Validation

Saving a rule refuses:

- an unknown user or team;
- a count below one;
- a path pattern that can never match;
- an exclusive rule that would leave a path with no rule at all, when a fallback
  exists that is meant to catch it.

A rule that cannot be satisfied is worse than no rule: it silently blocks every
merge on that path. Refusing it at save time is why validation is strict.

## Scope

One rule set per repository, applied to every protected branch. Repositories do
not differ per branch today; if they need to, that is a new decision.

## Dismissal on push

A push dismisses approvals for the requirements whose paths it changed, and keeps
the rest. An administrator can switch this off for a repository.

## Protecting the policy

Changing a rule is a mutation and is audited. If the policy itself must be
reviewed, add a path rule for the settings route — otherwise whoever can change
settings can loosen policy.

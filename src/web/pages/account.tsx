import type { HomeDestination } from "../../store/types";
import { Icon } from "../icons";
import { Avatar } from "./labels";
import { SETTINGS_NAV, SettingsCard, SettingsLayout, StatusMessage } from "./page-layout";
import type { ProfileUser } from "./profile";

export function SettingsProfilePage(props: {
  user: ProfileUser;
  saved: boolean;
  avatar?: { version: string; updatedAt: number } | undefined;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="How you appear across this installation."
      active="profile"
      items={SETTINGS_NAV}
    >
      {props.saved ? <StatusMessage>Profile saved.</StatusMessage> : null}

      <SettingsCard title="Avatar">
        <div class="cluster avatar-settings">
          <Avatar login={props.user.login} size={72} version={props.avatar?.version} />
          <form method="post" action="/settings/avatar" enctype="multipart/form-data" class="stack">
            {/* The zone is a label for the input, so the browser's own "Choose File / No
                file chosen" never appears beside a styled button. */}
            <div class="upload">
              <input
                class="upload__input visually-hidden"
                id="avatar-file"
                type="file"
                name="avatar"
                accept="image/png,image/jpeg,image/webp"
                required
              />
              <label class="upload__zone" for="avatar-file">
                <Icon name="upload" size={24} />
                <span class="upload__lead">Choose an image</span>
                <span class="upload__hint">
                  PNG, JPEG or WebP, up to 1 MiB. The type is read from the bytes, and SVG is
                  refused: an SVG served from this origin can run script.
                </span>
              </label>
            </div>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Upload avatar
              </button>
            </div>
          </form>
        </div>
      </SettingsCard>

      <SettingsCard title="Profile">
        <form method="post" action="/settings/profile" class="form">
          <label class="field">
            <span class="field__label">Display name</span>
            <input class="input" name="displayName" value={props.user.name ?? ""} maxlength={80} />
          </label>
          <label class="field">
            <span class="field__label">Bio</span>
            <textarea class="input" name="bio" rows={4} maxlength={2000}>
              {props.user.bio ?? ""}
            </textarea>
            <span class="field__hint">Shown on your profile, under your name.</span>
          </label>
          <label class="field">
            <span class="field__label">Pronouns</span>
            <input class="input" name="pronouns" value={props.user.pronouns ?? ""} maxlength={40} />
          </label>
          <label class="field">
            <span class="field__label">Location</span>
            <input
              class="input"
              name="location"
              value={props.user.location ?? ""}
              maxlength={120}
            />
          </label>
          <label class="field">
            <span class="field__label">Website</span>
            <input
              class="input"
              name="website"
              type="url"
              value={props.user.blog ?? ""}
              placeholder="https://example.com"
              maxlength={200}
            />
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Save profile
            </button>
          </div>
        </form>
      </SettingsCard>

      <SettingsCard title="Preview">
        <div class="profile-card">
          <Avatar login={props.user.login} size={64} />
          <strong>{props.user.name || props.user.login}</strong>
          <span class="muted">@{props.user.login}</span>
          {props.user.bio ? <p>{props.user.bio}</p> : null}
        </div>
      </SettingsCard>

      {props.avatar ? (
        <SettingsCard title="Remove avatar">
          <p class="muted">
            Your avatar goes back to the generated mark for your handle. Uploads are stored
            separately, so removing one keeps your profile fields.
          </p>
          <div class="form__actions row-gap">
            <a class="btn" href="/settings/avatar/delete">
              Remove avatar…
            </a>
          </div>
        </SettingsCard>
      ) : null}
    </SettingsLayout>
  );
}

/**
 * Closing the account (D36). The endpoint existed with no page reaching it, which is a
 * destructive action nobody could find; the mock's Danger group is the rail item, and this
 * is where it lands.
 */
export function DeleteAccountPage(props: { login: string }) {
  return (
    <SettingsLayout
      title="Settings"
      description="Closing your account ends every session and every token. What you wrote stays."
      active="danger"
      items={SETTINGS_NAV}
    >
      <SettingsCard title="Delete your account">
        <p class="muted">
          Your profile, passkeys, tokens and sessions go. Repositories and the issues, pulls and
          comments you wrote stay: they belong to the place they were written in, not to the
          account. A group you are the last administrator of refuses this, because that group would
          be left with nobody who can administer it.
        </p>
        <form method="post" action="/settings/delete" class="form">
          <label class="field">
            <span class="field__label">
              Type <code>{props.login}</code> to confirm
            </span>
            <input class="input mono" name="confirm" required autocomplete="off" />
          </label>
          <div class="form__actions">
            <button class="btn btn--danger" type="submit">
              Delete my account
            </button>
            {/* A confirmation offers a way not to confirm (0009): the red button is the
                decision, and the quiet one beside it is the answer "no". */}
            <a class="btn btn--quiet" href="/settings/profile">
              Cancel
            </a>
          </div>
        </form>
      </SettingsCard>
    </SettingsLayout>
  );
}

/** The five places `/` may land, in the order a person is likely to want them. */
const DESTINATIONS: Array<{ value: HomeDestination; label: string; detail: string }> = [
  {
    value: "home",
    label: "Home",
    detail: "the radar: what is happening across every repository you can read.",
  },
  { value: "repositories", label: "Repositories", detail: "the list of repositories." },
  { value: "issues", label: "Issues", detail: "your issues, as the issues console." },
  { value: "pulls", label: "Pull requests", detail: "the pull requests you are in." },
  { value: "groups", label: "Groups", detail: "the groups you belong to." },
];

export function AppearancePage(props: {
  theme: "system" | "light" | "dusk";
  saved: boolean;
  /** Where `/` lands for this account (0106). */
  destination: HomeDestination;
}) {
  const option = (value: "system" | "light" | "dusk", label: string, detail: string) => (
    <label class="check-row">
      <input type="radio" name="theme" value={value} checked={props.theme === value} />
      <span>
        <b>{label}</b> — {detail}
      </span>
    </label>
  );

  return (
    <SettingsLayout
      title="Settings"
      description="How Korrekt looks on this browser."
      active="appearance"
      items={SETTINGS_NAV}
    >
      {props.saved ? <StatusMessage>Appearance saved.</StatusMessage> : null}
      {/* Where `/` lands is the one preference that changes how the product feels, so it
          lives beside the theme rather than in a general page: both answer "what do I see
          first", and neither is about the account's data. */}
      <SettingsCard title="Where / lands">
        <form method="post" action="/settings/home-destination" class="form">
          <fieldset class="field field--group">
            <legend class="visually-hidden">Where / lands</legend>
            {DESTINATIONS.map((entry) => (
              <label class="check-row">
                <input
                  type="radio"
                  name="destination"
                  value={entry.value}
                  checked={props.destination === entry.value}
                />
                <span>
                  <b>{entry.label}</b> — {entry.detail}
                </span>
              </label>
            ))}
          </fieldset>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Save
            </button>
          </div>
        </form>
      </SettingsCard>

      <SettingsCard title="Theme">
        <form method="post" action="/settings/appearance" class="form">
          <fieldset class="field field--group">
            <legend class="visually-hidden">Theme</legend>
            {option("system", "System", "Follow the operating system setting.")}
            {option("light", "Light", "White field, black chrome.")}
            {option("dusk", "Dusk", "The dark field, with the same black chrome.")}
            <p class="field__hint">
              The switch in the header flips between light and dusk on any page. Choose System when
              you would rather Korrekt followed your operating system again.
            </p>
          </fieldset>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Save appearance
            </button>
          </div>
        </form>
      </SettingsCard>
    </SettingsLayout>
  );
}

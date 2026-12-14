import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesTeamMember, TEAM_MEMBER_DIRECTORY_COLUMNS, teamMemberDirectoryView } from "../lib/event-team-directory.mjs";

const member = { id: "test", role: "instructor", name: "Sample", station: "Robotics", governorate: "Alexandria", phone: "000", email: "sample@example.test", isActive: true, nationalId: "test-id", instapay: "test-pay", wallet: "test-wallet", idPhotoUrl: "test-url", notes: "test-notes" };
const source = file => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("directory readers get an allowlist of fields, never identity documents or payment information", () => {
  assert.deepEqual(Object.keys(teamMemberDirectoryView(member)), ["id","name","phone","email","governorate","station","isActive"]);
  assert.equal(teamMemberDirectoryView(member, true).nationalId, "test-id");
  assert.equal("idPhotoUrl" in teamMemberDirectoryView(member, "true"), false);
  assert.doesNotMatch(TEAM_MEMBER_DIRECTORY_COLUMNS, /national_id|id_photo_url|instapay|wallet|notes/);
});
test("the directory searches all members independently of legacy role", () => {
  for (const role of ["instructor", "usher", "organizer", null]) {
    assert.equal(matchesTeamMember({ ...member, role }, " robotics "), true);
    assert.equal(matchesTeamMember({ ...member, role }, "test-pay"), false);
  }
  assert.equal(matchesTeamMember(null, ""), false);
});
test("the page loader and API guard private fields with existing Events edit permissions", () => {
  assert.match(source("app/event-team/page.jsx"), /const canManagePrivate = canMutateTeam && featureAllowed\(gate.account, "events.team.member_edit"\)/);
  assert.match(source("app/api/events/team/route.js"), /const canManagePrivate = directPageMutationAccess[\s\S]*?featureGate\(gate, "events.team.member_edit"\).ok;[\s\S]*?listEventTeamMembers\(\{ canManagePrivate \}\)/);
  assert.match(source("lib/event-team-data.js"), /select: canManagePrivate === true \? "\*" : TEAM_MEMBER_DIRECTORY_COLUMNS/);
});
test("unified directory, quick profile, and registration coexist with no role tabs", () => {
  const client = source("components/events/EventTeamClient.jsx");
  assert.doesNotMatch(client, /ConnectedOrderStatusTabs|member\.role/);
  assert.match(client, /Registration link/);
  assert.match(client, /aria-label="Team members"/);
  assert.match(client, /canUpdateMember \? <section[^>]+aria-label="Identity details"/);
  assert.doesNotMatch(client, /<table/);
});

test("the authorized Event Team add control opens a single role-free form from the shared dock", () => {
  const client = source("components/events/EventTeamClient.jsx");
  const dock = source("components/events/EventsAddDock.jsx");
  assert.match(client, /canCreateMember \? <EventsAddDock onCreate=\{openAdd\} singleActionLabel="Add member"/);
  assert.match(client, /setMemberDialog\(\{ member: null \}\)/);
  assert.doesNotMatch(source("components/events/EventTeamDialogs.jsx"), /memberForm\.role|<span>Role<\/span>/);
  assert.match(dock, /singleActionLabel \? onCreate\(\)/);
  assert.match(dock, /return createPortal\(/);
  assert.match(source("app/event-team/page.jsx"), /events-add-dock-v1.css/);
  assert.match(source("components/events/EventTeamDialogs.jsx"), /return createPortal\([\s\S]+document.body/);
});
test("the member profile remains a native modal laid out from the lower edge", () => {
  const client = source("components/events/EventTeamClient.jsx");
  const css = source("public/css/event-team-directory-v1.css");
  assert.match(client, /profile.current.showModal\(\)/);
  assert.match(css, /position: fixed; inset: auto 0 0 !important; margin: 0 auto !important/);
  assert.match(css, /animation: team-profile-slide-up/);
  assert.match(css, /overflow-y: auto; overscroll-behavior: contain/);
  assert.match(css, /prefers-reduced-motion: reduce/);
});

test("photos are loaded per selected member behind the directory gate, without exposing ID documents", () => {
  const api = source("app/api/events/team/route.js");
  const data = source("lib/event-team-data.js");
  assert.match(api, /featureGate\(gate, "events.team.view"\)[\s\S]*?if \(!viewGate.ok\) return[\s\S]*?search\.get\("profilePhotoFor"\)[\s\S]*?readEventTeamMemberProfilePhoto\(selectedPhoto\)/);
  assert.match(api, /"Cache-Control": "private, no-store"/);
  assert.match(data, /selectById\(teamTable\(\), cleanId, \{ select: "profile_photo_path" \}\)[\s\S]*?eventTeamProfilePhotoUrl\(member\?\.profile_photo_path\)/);
  assert.doesNotMatch(TEAM_MEMBER_DIRECTORY_COLUMNS, /profile_photo_path/);
  assert.match(source("lib/event-team-profile-photo.js"), /assertPrivateStorageBucket\(BUCKET\)[\s\S]*?expiresIn: 180/);
});

test("profile shows payment separately only to existing authorized editors", () => {
  const client = source("components/events/EventTeamClient.jsx");
  assert.match(client, /canUpdateMember \? <section[^>]+aria-label="Payment details"[\s\S]*?selected.instapay[\s\S]*?selected.wallet/);
  assert.match(client, /canUpdateMember \? <section[^>]+aria-label="Identity details"[\s\S]*?selected.nationalId/);
  assert.match(client, /label="Experience"[^>]*>\{selected.station\}/);
  assert.match(client, /<MemberProfileAvatar member=\{selected\}/);
  assert.match(client, /canDeleteMember \? <details className="team-profile-menu"/);
});

test("authorized identity details are expanded and photos open inside a separate modal", () => {
  const client = source("components/events/EventTeamClient.jsx");
  const css = source("public/css/event-team-directory-v1.css");
  assert.match(client, /const idPhotoUrl = canUpdateMember &&/);
  assert.match(client, /label="ID photo" empty="No photo uploaded"/);
  assert.match(client, /aria-label="View ID photo"/);
  assert.match(client, /viewerPhoto && selected\?\.id === viewerPhoto.memberId && \(!viewerPhoto.isIdentity \|\| canUpdateMember\)/);
  assert.match(client, /function TeamPhotoViewer[\s\S]*?element.showModal\(\)[\s\S]*?referrerPolicy="no-referrer"/);
  assert.doesNotMatch(client, /team-directory-private/);
  assert.doesNotMatch(css, /bottom: 12px !important/);
});

test("the native sheet owns the opaque bottom edge and gives Android gestures only their required clearance", () => {
  const css = source("public/css/event-team-directory-v1.css");
  assert.match(css, /--team-gesture-max: env\(safe-area-max-inset-bottom,[^;]+/);
  assert.match(css, /bottom: calc\(var\(--team-gesture-inset\) - var\(--team-gesture-max\)\) !important/);
  assert.match(css, /dialog\.team-directory-profile \{[^}]+padding: 0 0 var\(--team-gesture-max\) !important[^}]+background: var\(--team-surface\)/);
  assert.match(css, /team-directory-profile-head > button:not\(\.team-profile-avatar\)/);
});

test("the profile action has breathing room inside the sheet and the larger avatar clears the title", () => {
  const css = source("public/css/event-team-directory-v1.css");
  assert.match(css, /\.team-directory-profile-actions \{[^}]+flex: none; padding: 9px 15px 12px;/);
  assert.match(css, /\.team-profile-avatar \{[^}]+top: -38px;[^}]+width: 76px; height: 76px;/);
  assert.match(css, /\.team-directory-profile-head \{[^}]+padding: 50px 52px 15px;/);
  assert.match(source("app/event-team/page.jsx"), /event-team-directory-v1\.css\?v=10/);
});

test("the public account and staff records do not assign a permanent role", () => {
  const portal = source("components/events/EventTeamPublicPortal.jsx");
  const auth = source("lib/event-team-public-auth.js");
  const data = source("lib/event-team-data.js");
  assert.doesNotMatch(portal, /profile\.role|roleConfig|ROLE_CONFIG/);
  assert.doesNotMatch(auth, /member\?*\.role|INVALID_ROLE/);
  assert.doesNotMatch(data, /body\?*\.role|row\?*\.role/);
  assert.match(data, /station: text\(body\?\.station/);
  assert.match(auth, /normalizeRole\(payload\.role\)/);
  assert.match(source("components/events/EventTeamMemberCalendar.jsx"), /Choose a role and shift/);
  assert.doesNotMatch(source("components/events/EventStaffingPanel.jsx"), /member\.role|Directory role/);
  assert.match(source("app/event-team/join/page.jsx"), /<EventTeamPublicPortal \/>/);
  for (const oldRole of ["instructor", "usher", "organizer"]) {
    assert.match(source(`app/event-team/join/${oldRole}/page.jsx`), /from "\.\.\/page"/);
  }
});

test("the entire Event Team card opens the member, with no search, tabs, status label, or arrow", () => {
  const client = source("components/events/EventTeamClient.jsx");
  assert.doesNotMatch(client, /Search members|filteredMembers|MemberStatus|team-directory-end|chevron-right|ConnectedOrderStatusTabs/);
  assert.match(client, /className="team-directory-card" aria-haspopup="dialog"[\s\S]*?onClick=\{\(\) => onOpen\(member.id\)\}/);
  assert.match(client, /member.isActive === false[\s\S]*?team-directory-avatar/);
  assert.match(client, /team-directory-meta[\s\S]*?member.governorate[\s\S]*?member.station/);
  assert.match(source("components/AppShell.jsx"), /activePath !== "\/next\/event-team" \? <HeaderSearch/);
});

test("portrait requests are scoped to near-visible cards and the current profile", () => {
  const client = source("components/events/EventTeamClient.jsx");
  assert.match(client, /useMemberPhoto\(member, nearViewport\)/);
  assert.match(client, /new IntersectionObserver[\s\S]*?if \(!entry\?\.isIntersecting\) return;[\s\S]*?setNearViewport\(true\)/);
  assert.match(client, /return \(\) => request.abort\(\)/);
  assert.match(client, /referrerPolicy="no-referrer" onError=\{clearPhoto\}/);
});

test("the icon-only share button has an accessible label and copies the same public URL", () => {
  const client = source("components/events/EventTeamClient.jsx");
  assert.match(client, /className="team-registration-button" onClick=\{copyPublicLink\}\s+aria-label="Copy registration link"[^>]*>\s*<EventIcon name="share" \/>\s*<\/button>/);
  const css = source("public/css/event-team-directory-v1.css");
  assert.match(css, /\.team-registration-button \{[^}]*width: 48px; height: 44px;[^}]*border-radius: 999px;[^}]*background: var\(--team-surface\)/);
  assert.match(client, /window.location.origin.*\/next\/event-team\/join/);
  assert.match(client, /navigator\.clipboard\.writeText\(url\)/);
});

test("the full-width profile edit button keeps its icon compact independently of the registration action", () => {
  const css = source("public/css/event-team-directory-v1.css");
  assert.match(css, /\.team-directory-profile-actions > button \{[^}]*display: flex;[^}]*width: 100%; min-height: 44px;/);
  assert.match(css, /\.team-directory-profile-actions > button > svg \{[^}]*width: 17px; height: 17px; flex: 0 0 17px;/);
  assert.match(css, /\.team-directory-profile-body \{[^}]*overflow-y: auto;/);
});

test("only the internal Add modal uses the registration layout while leaving Edit separate", () => {
  const client = source("components/events/EventTeamDialogs.jsx");
  const add = client.slice(client.indexOf("function AddMemberForm"), client.indexOf("export function EventTeamMemberDialog"));
  assert.match(client, /if \(!editing\) return \(\s*<Modal label="Add team member" onClose=\{close\} registrationStyle/);
  assert.match(client, /label="Edit team member"\s+onClose=\{close\}/);
  for (const group of ["Personal details", "Experience", "Identity verification", "Account security", "Additional"]) {
    assert.ok(add.includes(`title="${group}"`));
  }
  assert.match(add, /<header className=\{\x60event-team-add-header/);
  assert.match(add, /<PhotoPicker kind="profile" placement="header"/);
  assert.match(add, /<button type="submit" className="event-team-public-primary" disabled=\{busy\}>\s*\{busy \? "Saving\.\.\." : "Add member"\}\s*<\/button>/);
  assert.doesNotMatch(add, /event-team-public-switch|Sign up|Sign in|Active team member/);
  assert.match(add, /canUploadPhoto \? <PhotoPicker kind="id"/);
  assert.match(add, /EVENT_TEAM_PAYMENT_METHODS\.map/);
  assert.match(add, /navigator\.vibrate\(\[65, 35, 90\]\)/);
  assert.match(add, /noValidate onSubmit=\{submitAdd\}/);
  assert.doesNotMatch(add, /<textarea[^>]*required/);
  assert.match(source("public/css/event-team-add-v1.css"), /aria-invalid="true"[\s\S]*?border-color: #dc3545/);
  assert.match(client, /action: editing \? "update-member" : "create-member-account"/);
  assert.match(source("app/event-team/page.jsx"), /event-team-public\.css[^"]+"[^\n]+event-team-add-v1\.css/);
  assert.match(source("public/css/event-team-add-v1.css"), /100dvh[^;]+;[\s\S]*?overflow: visible;[\s\S]*?\.event-team-add-body \{[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain/);
});

test("Add Member is flush to the bottom and spans the mobile viewport independently of the dock", () => {
  const css = source("public/css/event-team-add-v1.css");
  assert.match(css, /\.event-team-modal-overlay\.event-team-add-overlay \{[^}]*align-items: flex-end;[^}]*padding: 0 !important;/);
  assert.match(css, /\.event-team-add-overlay\) .ops-mobile-dock-quick-open \{[^}]*visibility: hidden !important;/);
  assert.match(css, /border-radius: 26px 26px 0 0;[^}]*animation: team-profile-slide-up/);
  assert.match(css, /padding-bottom: calc\(19px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(css, /max-width: 768px[^}]*\.events-modal\.event-team-add-modal \{ width: 100%; max-width: none;/);
  assert.match(css, /prefers-reduced-motion: reduce[^}]*animation: none;/);
  assert.match(css, /\.event-team-add-actions\s*\{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.event-team-add-avatar \{[^}]*top: 0; left: 50%; transform: translate\(-50%, -50%\)/);
  assert.match(source("app/event-team/page.jsx"), /event-team-add-v1\.css\?v=8/);
});

test("Add Member uses a monochrome person avatar and field-level errors without a repeated summary", () => {
  const dialogs = source("components/events/EventTeamDialogs.jsx");
  const add = dialogs.slice(dialogs.indexOf("function AddMemberForm"), dialogs.indexOf("export function EventTeamMemberDialog"));
  const picker = source("components/events/EventTeamPhotoPicker.jsx");
  const header = picker.slice(picker.indexOf('if (profile && placement === "header")'), picker.indexOf('return <div className={profile'));
  assert.ok(header.includes('<FormIcon name="user" />'));
  assert.ok(header.includes('aria-label={value ? "Replace profile image" : "Upload profile image"}'));
  assert.ok(header.includes('className="et-photo-error">{validationMessage}'));
  assert.ok(!header.includes('Upload profile image · Required'));
  assert.ok(!add.includes("Complete the highlighted fields"));
  assert.ok(add.includes('{error ? <p role="alert"'));
  const css = source("public/css/event-team-add-v1.css");
  assert.ok(css.includes('border: 2px solid #171717; border-radius: 50%; background: #fff; color: #171717;'));
});

test("Add and public signup share the profile picker and the same native governorate list", async () => {
  const client = source("components/events/EventTeamDialogs.jsx");
  const portal = source("components/events/EventTeamPublicPortal.jsx");
  const { GOVERNORATES } = await import("../lib/event-team-form-fields.mjs");
  assert.equal(new Set(GOVERNORATES).size, 27);
  for (const view of [client, portal]) {
    assert.match(view, /import \{[^}]*PhotoPicker[^}]*\} from "\.\/EventTeamPhotoPicker"/);
    assert.match(view, /GOVERNORATES\.map\(value => <option key=\{value\}>\{value\}<\/option>\)/);
  }
  assert.match(client, /canUploadPhoto \? <PhotoPicker kind="profile"/);
  assert.match(client, /canUploadPhoto && profileDataUrl \? \{ profilePhotoDataUrl: profileDataUrl \}/);
  assert.match(client, /<select required \{\.\.\.bind\("governorate"\)\}/);
});

test("creating a member with a photo checks upload access and stores only a private server-generated path", () => {
  const api = source("app/api/events/team/route.js");
  const data = source("lib/event-team-data.js");
  assert.match(api, /if \(action === "create-member"\)[\s\S]*?const photoGate = featureGate\(gate, "events.team.photo_upload"\);\s*if \(!photoGate.ok\) return[\s\S]*?createEventTeamMember\([^\n]*profilePhotoDataUrl/);
  assert.match(data, /newProfilePhotoPath = await storeEventTeamProfilePhoto\(profilePhotoDataUrl\);\s*payload.profile_photo_path = newProfilePhotoPath;/);
  assert.match(data, /await insert\(teamTable\(\), payload\);[\s\S]*?if \(newProfilePhotoPath\) await removeEventTeamProfilePhoto\(newProfilePhotoPath\)/);
  const directory = source("lib/event-team-directory.mjs");
  assert.doesNotMatch(directory, /profilePhotoDataUrl|profile_photo_path/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const client = read("components/users-center/UsersCenterClient.jsx");
const css = read("public/css/users-center-directory-v339.css");
const dock = read("components/events/EventsAddDock.jsx");
const dockCss = read("public/css/events-add-dock-v1.css");
const page = read("app/users-center/page.jsx");
const bits = client.slice(client.indexOf("  const addOptions = ["), client.indexOf("  function openSignups()"));
function optionsAndClick(access, selectionMode = false, selectedDepartment = null) {
  const actions = [];
  const result = vm.runInNewContext(bits + "\n({addOptions,openDockCreation});", {
    access, selectionMode, selectedDepartment,
    protectedOpen: (descriptor, open) => { actions.push(descriptor.message); open(); },
    openMember: mode => actions.push(mode),
    openDepartmentCreate: () => actions.push("department"),
  });
  return { ...result, actions };
}

test("the large title and inline Add cards are removed while the overview and tabs remain", () => {
  assert.doesNotMatch(client, /<header className="ua-directory-hero"/);
  assert.doesNotMatch(client, /<AddMemberCard|<AddDepartmentFolder/);
  assert.match(client, /<PageApprovalWorkflows/);
  assert.match(client, /className="ua-directory-metrics"/);
  assert.match(client, /className="ua-directory-tabs"/);
  assert.match(client, /visibleUsers.length \? <div className="ua-directory-users__grid"/);
  assert.match(client, /filteredMembers.length \? <div className="ua-members-grid"/);
});
test("each creation permission exposes exactly its own option, and no permission exposes no dock", () => {
  for (const [memberCreate,departmentCreate,expected] of [[true,true,["member","department"]],[true,false,["member"]],[false,true,["department"]],[false,false,[]]]) {
    const {addOptions} = optionsAndClick({memberCreate,departmentCreate});
    assert.deepEqual(Array.from(addOptions, option => option.key), expected);
  }
  assert.match(client, /!selectionMode && addOptions.length > 0 \? <EventsAddDock actionOptions=\{addOptions\} actionLabel="Add" actionPresentation="circles" onCreate=\{openDockCreation\}/);
});
test("member and department options call existing protected creation handlers", () => {
  const both = optionsAndClick({memberCreate:true,departmentCreate:true});
  both.openDockCreation("member"); both.openDockCreation("department"); both.openDockCreation("unknown");
  assert.deepEqual(both.actions, ["Create a new user account?", "create", "department"]);
  const selected = optionsAndClick({memberCreate:true,departmentCreate:false},false,{name:"Operations"});
  selected.openDockCreation("member"); selected.openDockCreation("department");
  assert.deepEqual(selected.actions, ["Create a new account in Operations?", "create"]);
  const blocked = optionsAndClick({memberCreate:false,departmentCreate:false});
  blocked.openDockCreation("member"); blocked.openDockCreation("department");
  assert.deepEqual(blocked.actions, []);
  const bulk = optionsAndClick({memberCreate:true,departmentCreate:true},true);
  bulk.openDockCreation("member"); bulk.openDockCreation("department");
  assert.deepEqual(bulk.actions, []);
  assert.match(client, /function protectedOpen\(descriptor, opener\) \{ return protect/);
  assert.match(client, /function openDepartmentCreate\(\)[\s\S]*?protectedOpen\(\{ title: "Create department"/);
});
test("the shared Events dock is loaded and uses the existing three-rail geometry and menu",()=>{
  assert.match(page,/users-center-directory-v339\.css\?v=users-dock-v1/);
  assert.match(page,/events-add-dock-v1\.css\?v=3/);
  assert.match(dock,/mobile-dock-home-rail/);
  assert.match(dock,/mobile-dock-pages-clip/);
  assert.match(dock,/return createPortal\(/);
  assert.match(dock,/actionOptions.some\(option => option.key === status\)/);
  assert.match(dock,/inert=\{!open\}/);
  assert.match(dockCss,/grid-template-columns: var\(--events-add-dock-side-w\) minmax\(0, 1fr\) var\(--events-add-dock-side-w\)/);
  assert.match(dockCss,/bottom: calc\(100% \+ 12px\)/);
  assert.match(css,/body.user-access-page .ua-directory-v339 > .events-add-inline/);
});
test("event creation and existing variants retain their existing handlers",()=>{
  assert.match(dock,/singleActionLabel \? onCreate\(\) : setOpen/);
  assert.match(dock,/isComponent \? componentOptions.map/);
  assert.match(dock,/isMember \? memberOptions.map/);
  assert.match(dock,/disabled=\{!canConfirm\}/);
  assert.match(dock,/disabled=\{!canCreatePending\}/);
  assert.match(dock,/choose\("confirmed"\)/);
  assert.match(dock,/choose\("pending"\)/);
});

test("only the Users Center requests the circular icon-only presentation", () => {
  assert.match(client, /actionPresentation="circles"/);
  assert.match(client, /label: "Add Member", icon: "user-plus"/);
  assert.match(client, /label: "Add Department", icon: "building"/);
  assert.match(dock, /actionPresentation = "list"/);
  assert.match(dock, /isAction && actionPresentation === "circles"/);
  assert.match(dock, /aria-label=\{label\} title=\{isCircularAction \? label : undefined\}/);
  assert.match(dock, /!isCircularAction \? <strong>\{label\}<\/strong> : null/);
  assert.match(read("components/events/EventIcon.jsx"), /"user-plus":/);
  assert.match(page, /users-dock-v1-circles/);
});
test("floating circles are equal, centered, separate, and do not intercept outside taps", () => {
  const styles = css.slice(css.indexOf("/* Approved Users Center float menu."));
  assert.match(styles, /--ua-add-circle-radius: 28px/);
  assert.match(styles, /left: calc\(50% - var\(--ua-add-circle-radius\)\)/);
  assert.match(styles, /flex-direction: column-reverse/);
  assert.match(styles, /gap: var\(--ua-add-circle-gap\)/);
  assert.match(styles, /width: calc\(var\(--ua-add-circle-radius\) \* 2\)/);
  assert.match(styles, /height: calc\(var\(--ua-add-circle-radius\) \* 2\)/);
  assert.match(styles, /border-radius: 50%/);
  assert.match(styles, /background: transparent;\s*box-shadow: none/);
  assert.match(styles, /data-open="true"\] > \.events-add-menu__choice \{\s*pointer-events: auto/);
  assert.doesNotMatch(styles, /::before|::after/);
});

test("icon-only circles override the inherited two-column text menu grid", () => {
  const shared = dockCss.match(/\.events-add-menu \.events-add-menu__choice \{([\s\S]*?)\}/)[1];
  assert.match(shared, /grid-template-columns: 36px minmax\(0, 1fr\)/);
  const choice = css.match(/body\.user-access-page \.events-add-menu--circles > \.events-add-menu__choice \{([\s\S]*?)\}/)[1];
  assert.match(choice, /grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(choice, /grid-template-rows: minmax\(0, 1fr\);/);
  assert.match(choice, /gap: 0;/);
  assert.match(choice, /place-items: center;/);
  const icon = css.match(/body\.user-access-page \.events-add-menu--circles \.events-add-menu__icon \{([\s\S]*?)\}/)[1];
  assert.match(icon, /place-self: center;/);
  assert.match(icon, /margin: 0;/);
  assert.match(icon, /padding: 0;/);
  assert.match(page, /users-dock-v1-circles-centered-v2/);
});

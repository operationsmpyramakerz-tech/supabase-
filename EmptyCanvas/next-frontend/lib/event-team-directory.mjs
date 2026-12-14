export const TEAM_MEMBER_DIRECTORY_COLUMNS = "id,name,phone,email,governorate,station,is_active";

export function teamMemberDirectoryView(member, canManagePrivate = false) {
  const { id, name, phone, email, governorate, station, isActive } = member;
  if (canManagePrivate === true) return member;
  return { id, name, phone, email, governorate, station, isActive };
}

export function matchesTeamMember(member, query) {
  if (!member) return false;
  const needle = String(query ?? "").trim().toLowerCase();
  return [member.name, member.phone, member.email, member.governorate, member.station]
    .some(value => String(value ?? "").toLowerCase().includes(needle));
}

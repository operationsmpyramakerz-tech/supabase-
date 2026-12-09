export const TEAM_MEMBER_DIRECTORY_COLUMNS = "id,role,name,phone,email,governorate,station,is_active";

export function teamMemberDirectoryView(member, canManagePrivate = false) {
  const { id, role, name, phone, email, governorate, station, isActive } = member;
  if (canManagePrivate === true) return member;
  return { id, role, name, phone, email, governorate, station, isActive };
}

export function matchesTeamMember(member, role, query) {
  if (member?.role !== role) return false;
  const needle = String(query ?? "").trim().toLowerCase();
  return [member.name, member.phone, member.email, member.governorate, member.station]
    .some(value => String(value ?? "").toLowerCase().includes(needle));
}

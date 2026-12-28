(() => {
  const token=location.hash.slice(1);
  const byId=id=>document.getElementById(id);
  const state=byId("state"), details=byId("details"), actions=byId("actions");
  const accept=byId("accept"), decline=byId("decline"), retry=byId("retry");
  let busy=false;
  const clock=value=>{const m=/^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || ""));if(!m)return "—";const h=Number(m[1]);return `${h%12||12}:${m[2]} ${h<12?"AM":"PM"}`;};
  function list(id, rows, empty) {
    byId(id).replaceChildren(...(rows.length ? rows : [empty]).map(text=>{
      const li=document.createElement("li"); li.textContent=text; return li;
    }));
  }
  async function load(reply=null) {
    if(busy) return;
    retry.hidden=true;
    if(!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      state.textContent="This invitation link is invalid or incomplete.";
      return;
    }
    busy=true; accept.disabled=true; decline.disabled=true;
    try {
      const res=await fetch(location.pathname,{method:"POST",headers:{"Content-Type":"application/json"},
        credentials:"omit",cache:"no-store",body:JSON.stringify({token,reply})});
      if(res.status===404) {
        details.hidden=true; actions.hidden=true;
        state.textContent="This invitation is no longer available."; return;
      }
      const data=await res.json();
      if(!res.ok || !data.ok) throw new Error();
      const d=data.details;
      byId("event-title").textContent=d.name;
      byId("date").textContent=d.day;
      byId("place").textContent=[d.school,d.governorate].filter(Boolean).join(" · ");
      byId("schedule").textContent=[d.starts,d.ends].filter(Boolean).join(" – ");
      const role=byId("role"); if(role) { role.hidden=!d.roleLabel; role.textContent=d.roleLabel ? "Role: "+d.roleLabel : ""; }
      const map=byId("location"); map.hidden=!d.mapUrl; if(d.mapUrl) map.href=d.mapUrl;
      list("stations",d.stations,"No stations listed yet.");
      list("agenda",d.slots.map(slot=>[`${clock(slot.start)} – ${clock(slot.end)}`,slot.label,...slot.stations].filter(Boolean).join(" · ")),"No agenda items for this day yet.");
      state.textContent=data.reply==="accepted" ? "Accepted. The organizer can see that you’re available. This is not a station assignment."
        : data.reply==="declined" ? "Declined. The organizer can see that you’re not available."
        : "Let the organizer know if you’re available on this day.";
      details.hidden=false; actions.hidden=false;
      accept.disabled=data.reply==="accepted"; decline.disabled=data.reply==="declined";
    } catch {
      actions.hidden=true;
      state.textContent="Could not verify the invitation or save your reply. Reload to check your response.";
      retry.hidden=false;
    } finally { busy=false; }
  }
  accept.addEventListener("click",()=>load("accepted"));
  decline.addEventListener("click",()=>load("declined"));
  retry.addEventListener("click",()=>load());
  load();
})();

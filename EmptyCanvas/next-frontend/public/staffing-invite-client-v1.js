(() => {
  const token = location.hash.slice(1);
  const node = id => document.getElementById(id);
  let running = false;
  async function exchange(reply = null) {
    if (running) return;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      node("state").textContent = "This invitation link is invalid or no longer available.";
      return;
    }
    running = true;
    node("retry").hidden = true;
    node("accept").disabled = node("decline").disabled = true;
    if (reply) node("state").textContent = "Saving your response…";
    try {
      const res = await fetch(location.pathname, { method: "POST", credentials: "omit", cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, reply }) });
      if (res.status === 404 || res.status === 400) {
        node("actions").hidden = node("details").hidden = true;
        node("state").textContent = "This link is expired or has been replaced. Ask Operations for a new invitation.";
        return;
      }
      const body = await res.json();
      if (!res.ok || !body.ok) throw new Error("Invitation unavailable");
      if (body.response === "pending") {
        node("event-title").textContent = body.event;
        for (const id of ["placement", "schedule", "venue"]) node(id).textContent = body[id] || "";
        node("state").textContent = "Please accept or decline this shift. No sign-in needed.";
        node("actions").hidden = node("details").hidden = false;
      } else {
        node("actions").hidden = true;
        node("state").textContent = body.response === "confirmed" ? "You’re confirmed for this shift." : "This shift was declined.";
      }
    } catch {
      node("actions").hidden = true;
      node("state").textContent = reply ? "Your response may not have been saved. Check the current status." : "Could not load this invitation. Try again.";
      node("retry").hidden = false;
    } finally {
      running = false;
      node("accept").disabled = node("decline").disabled = false;
    }
  }
  node("accept").addEventListener("click", () => exchange("confirmed"));
  node("decline").addEventListener("click", () => exchange("declined"));
  node("retry").addEventListener("click", () => exchange());
  window.addEventListener("hashchange", () => location.reload());
  exchange();
})();

// events branch: show "Party rooms" on the staff home only for people the owner made room managers.
fetch("/api/rooms/me", { credentials: "same-origin" }).then((r) => { if (r.ok) document.getElementById("roomsLink").hidden = false; }).catch(() => {});

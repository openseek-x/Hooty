# Port forwards

Port forwards give a program listening on a port of a machine (a dev server on 5173) an address of its own: private
to the owner signed in, or public for anyone with the link. Agents forward ports of the machine they work on with
their tools; an owner sees, opens, shares and closes forwards in Settings. (Hooty: over the Hooty cloud a forward is
shared for a limited time, with a password or publicly: "Shares" below. A carrier without `link` in its status keeps
the upstream public switch.)

## What it adds
- **Port forwards** (kind `pi.ports.forwards`, configuration, one of the agent tools): one seeded at Global, named
  "Port forwards", holding only the agents' tools' switches (`disabled`, a value per thing); the forwards are their
  machine's carrier's. It decides who sees the forwards of the machines at a place, who opens and closes them, and
  which tools the agents get: one switch per tool (`list`, `open`, `close`) and `manage` (Agents pick their own tools).
  An `override` kind: the nearest one in effect at a place applies. People at Editor make one nearer (Override here),
  agents only at Admin.
- **Forward carriers** (server registry `pi.ports.carriers`): what forwards a machine kind's ports. The Radius plugin
  carries This device's and the Radius machine's; a machine kind without a carrier (an SSH host) can't forward.

## For agents
`pi__ports__forwards`, installed while the nearest port forwards thing the session holds grants the agents Use, each
tool only while its switch is on (a call of one switched off since is refused). Each tool acts on the machine the
calling conversation works on (a conversation working on no machine is refused) and needs the agents' Work on it.
- `list()`: the machine's forwards and whether it can forward now: `{ status, forwards }`, `status.kind` being
  `ready` or `unavailable` (with `problem`, the reason: signed out, remote access off, the machine offline). On a
  machine whose kind can't forward (an SSH host) every tool is refused.
- `open({ port, name? })`: forwards `port`, private to the owner, and answers the forward. One forward per port: a port
  already forwarded gets the name given. `name` is at most 40 characters. Agents can't share a forward with anyone: the
  tool's words send them to the owner, who shares and confirms in Settings.
- `close({ port })`: closes the port's forward, its addresses stop working; answers `{ closed }`, `null` when the
  port had none.

A forward is `{ forward, port, name, public, opened, url, publicUrl, share?, serving? }`: `url` opens it for the owner
signed in (`null` while not known yet); `opened` says whether a person or a session's agents opened it (`null`: not
this Pi); `share` is its latest share, whose `url` agents never get (`null`); `serving` whether a program listens on
the port now; `public` and `publicUrl` are the upstream public switch's, false and `null` where shares are. Open and close are safe to run again after a restart: a rerun answers the first run's.

```ts
const forward = await tools.pi__ports__forwards__open({ port: 5173, name: "Shop preview" });
return forward.url ?? "address not known yet";
```

While `manage` is on, the kind's own tools are there too: `make({ workspace?, disabled? })` (Admin only: one nearer
with the switches given), `config({ thing })` (the switches off) and `switch({ thing, tool, on })` (one switch, `manage`
too; Edit only). With `manage` off where the thing is in effect they are withheld and a call of one is refused.

The transcript shows a forward the agents opened as a card. Its title and **Open in new tab** icon open the owner's
address. The copy icon copies that address. When the forward is public, **Copy public link** copies the address anyone
can use. A closed forward shows **Closed** without links.

## For people
- **Global Settings → Agent tools → Port forwards** lists each supported machine, its forwards (name, port, who
  opened it, Public) and why it can't forward now. If the Pi needs a Radius sign-in or Remote access is off,
  readers with access to Global's Radius connection can open its Settings directly. Expand a failure for details.
- Under a machine, **Forward a port** submits the port and optional name. Open an existing forward to see its state,
  open or copy its links, share it or close it. (A carrier without shares also has the **Anyone with the link**
  checkbox, and changes access immediately.)
- **Share with others** (Hooty): pick a password or public, when it ends (15 minutes, 1 hour, 24 hours, 7 days or a time
  of your own; 1 hour by default), then confirm the port, who can open it and the end. The password is shown and copied
  once, right after sharing or resetting it. While shared: copy the link, change the end, reset the password, switch
  between password and public (a new link; the old one stops), or stop.
- **Session settings → Port forwards** lists only the forwards that session's agents opened. On a phone, expand
  **Details** in the same drawer. An inherited setting is read-only here.
- Under **Agent tools** in the same part: a switch per tool ("List forwards", "Open forwards", "Close forwards") and
  "Agents pick their own tools"; a flip changes its own setting at once. Override here starts its checkboxes from the
  switches of the one it overrides and submits the selection with Make.
- Opening, making public and closing are an owner's only: the forwards go out under the owner's account. Others with
  Read see the list.

## Rules
- Ticks: Read ("See port forwards and which tools are on", Viewer) lets a person see the forwards and the switches;
  Use ("Forward ports", Viewer, agents only) gives the tools switched on; Manage ("Open and close port forwards",
  people) is an Admin's, and the methods also require an owner; Edit ("Switch the port forward tools on and off",
  people at Editor, agents at Admin) flips the switches. Every call also passes the machine rule: a person needs Use on
  the machine, the agents Work.
- To keep agents from forwarding, switch the tools off, take the agents' Use away on the port forwards thing, or
  Disable here: "nobody here and below sees port forwards, and agents here and below get no port forward tools".
- One forward per port per machine; reopening a port keeps how it was first opened.
- This device forwards only while the Pi is signed in to Radius and remote access is on (Global → Radius connection); otherwise
  its forwards are still listed, closed or made private, but none opens. While remote access is off, an owner turns it
  on right there (Radius's offer, `RemoteAccessOffer`); anyone else, and everyone while signed out, gets the link to
  Global → Radius connection. This Pi's own port is never forwarded, and
  This device holds at most 50 forwards.
- Shares (Hooty). The cloud decides who opens one and until when, on its own clock; this Pi checks again that it stands.
  - At most one live share per forward. An ended share (expired, stopped, out of traffic, another program on the port)
    never comes back: sharing again is a new id and a new address. The owner's own address is another one, untouched.
  - `share`, `changeShare` and `stopShare` are an owner's; no agent has them. `share` names the port the owner confirmed
    and, when one is live, the share it `replaces`; `changeShare` names the `version` the owner saw.
  - Only the modes the gateway names (`link.modes`) are offered. An old gateway names none: no share, never a public
    one instead. A row stored as public by an earlier version stays private until an owner shares it.
  - A share is of the program that listened when the owner confirmed (its name and folder; macOS and Linux). Another one
    on the port ends the share; the same one started again keeps it.
  - Not forwardable: this Pi's own ports, ports below 1024 but 80 and 443, and those of databases, remote sign-in and
    debuggers.
- A forward's id is its carrier's (lowercase letters and digits, at most 24: Radius puts it in a DNS label). A public
  address needs no sign-in; the private one only lets the owner in.

## More
`pi:plugins` (the `override` kind: Override here and Disable here), `pi:harness` ("Tools on a kind (acting)"). The
carriers' registry is `ForwardCarriers` (`@earendil-works/pi-roam/v1/server/ports`). Related plugins: `pi.radius` (the
carriers, remote access), `pi.environments` (machines and the machine rule).

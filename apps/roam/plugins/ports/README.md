# Port forwards

Port forwards give a program listening on a port of a machine (a dev server on 5173) an address of its own: private
to the owner signed in, or public for anyone with the link. Agents forward ports of the machine they work on with
their tools; an owner sees, opens, shares and closes forwards in Settings. (Hooty: over the Hooty cloud a forward is
shared for a limited time, with a password or publicly: "Shares" below. A carrier without `link` in its status keeps
the upstream public switch.)

## What it adds
- **Port forward tools** (kind `pi.ports.forwards`, configuration, one of the agent tools): one seeded at Global,
  named "Port forward tools" ("Port forwards" in a Pi older than that name; rename it there), holding only the agents'
  tools' switches (`disabled`, a value per thing): one per tool (`list`, `open`, `close`) and `manage` (Agents in here
  can change this). The agents' alone: what people see and change of a machine's forwards doesn't depend on it. An `override` kind: the nearest one in effect at a place applies. People at Editor make one nearer (Override here),
  agents only at Admin.
- **A machine's port forwards** (a part at the end of every machine's Settings, `MachineSettingsParts`): its forwards,
  which are its carrier's, or why it can't forward now, for whoever sees the machine there (`ForwardsOn`).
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
- Open a machine's **Settings → Port forwards** for that machine's list and connection status. The shortcut in
  **Hooty Cloud → Port forwards** opens This device. Machines without a carrier, such as SSH hosts, have no section.
- **Forward a port** accepts a port and optional name. Choose a forward to open its owner address, share or close it.
  Inherited machines are read-only here. Manage them where they were added. A carrier without timed shares may offer
  the **Anyone with the link** checkbox instead.
- **Share with others** (Hooty): pick a password or public, when it ends (15 minutes, 1 hour, 24 hours, 7 days or a time
  of your own; 1 hour by default), then confirm the port, who can open it and the end. The password is shown and copied
  once, right after sharing or resetting it. While shared: copy the link, change the end, reset the password, switch
  between password and public (a new link; the old one stops), or stop.
- In session settings an inherited machine lists only forwards its session's agents opened. A machine added to the
  session lists all its forwards. On a phone, expand **Details** in the same drawer.
- **Agent tools → Port forward tools** controls which tools agents get and whether they can change the switches.
  Upgrading to v2 preserves the switches and existing names. An older setting may still be named “Port forwards”.

## Rules
- Read or Use on the machine lets a person see the list. Only an owner with Use can open, change or close forwards
  as a person. The server withholds timed share URLs from non-owners and agents. Only the owner sees a newly
  issued password, once. Changes to the machine's access or ownership take effect on open pages too.
- The v2 port forward tools no longer have the old Manage permission. Disabling or overriding tools affects agents
  only. It never hides the list from people who can see the machine or closes a running forward.
- The tools' ticks: Read ("See which tools are on", Viewer); Use ("Forward ports", Viewer, agents only) gives the tools
  switched on, each call also needing the agents' Work on the machine; Edit ("Switch the port forward tools on and off",
  people at Editor, agents at Admin) flips the switches.
- To keep agents from forwarding, switch the tools off, take the agents' Use away on the port forward tools, or
  Disable here: "agents here and below get no port forward tools". What is open stays open: a forward ends only when it
  is closed.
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

# Texpile server specification

There are two ways to run something of your own:

- **Your own storage.** Keep `texpile-server.js` and write where the files go. This is [Storage](#storage).
- **Your own server.** Write a program that answers the Texpile app. This is [What the app asks of a server](#what-the-app-asks-of-a-server).

## Storage

A storage has one function. The server calls it once for each project it opens.

```ts
interface Storage {
	open(project: { id: string; name: string; owner: string }): FolderStorage;
}
```

`id` never changes and is unique on the server. `name` is unique for its `owner`, ignoring case.

`FolderStorage` is the files of one project. `storage.ts` holds the types.

| Function                  | Returns                        | Description                                                                                         |
| ------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------- |
| `list()`                  | `{ path, version, size }[]`    | Every file of the project, in all its folders. An empty list for a new project                      |
| `read(path)`              | `Uint8Array`                   | The file's bytes                                                                                    |
| `write(path, bytes, was)` | the new version, or `null`     | Writes the file if it is still at version `was`. `null` for `was` means the file does not exist yet |
| `remove(path, was)`       | `true`, or `false`             | Deletes the file if it is still at version `was`                                                    |
| `watch(changed)`          | a function that stops watching | Optional. Calls `changed` when a file may have changed outside Texpile                              |

### Paths

Paths use forward slashes and start at the project's folder, such as `figures/map.pdf`. The server never asks for a path with `..` in it. Create the folders a path needs. The server ignores empty folders.

### Versions

A version is any text that changes whenever the file's bytes change. An ETag, a revision number or a modification time with the size all work. The server compares versions and never reads anything into them.

`list` and `write` have to report the same version for the same file. If they differ, the server reads the file again each time, finds the same bytes and carries on.

### Changes made by somebody else

`write` returns `null` and `remove` returns `false` when the file is at another version than `was`. The server then reads the storage again, merges both changes and saves once more.

Check and write in one step where the storage offers it. With S3 this is `If-Match: <was>`, or `If-None-Match: *` when `was` is `null`.

### Errors

Throw an error for anything else, such as a lost connection. The server keeps the edits and tries again later. Throw also when it is uncertain that a write arrived, because the server finds out at the next `list`.

A list without files for a project that had some counts as an error too, so an unplugged disk empties no project.

### Watching

The server calls `list` every 60 seconds while people have the project open and before every save. `watch` makes changes from outside appear sooner. Call `changed` once after a burst of changes.

### When the server saves

Edits go into the server's own `data` folder every second. They reach the storage two minutes after the last edit, every ten minutes during steady typing, and when the last person leaves. One save writes the changed files first and then removes the deleted ones, one after the other.

## What the app asks of a server

The app reaches a server at `https://<address>`, where the address is a host name with an optional port. Plain `http` works for `localhost` and `127.0.0.1`.

### Who is asking

Every request except `GET /texpile.json` and the editing connection carries `Authorization: Bearer <key>`. The key is any text without spaces that the server gave the person. Answer `401` with `signed-out` to a key you do not know. The app then forgets the key.

A refusal is a status of 400 or more with `{ "error": "<code>" }`.

### About the server

| Request             | Answer                                                 |
| ------------------- | ------------------------------------------------------ |
| `GET /texpile.json` | `{ "protocol": 1, "name": "Physics Lab" }`, for anyone |
| `GET /me`           | `{ "login": "maya" }`                                  |

`protocol` is the version of this specification. The app refuses a server with a higher one than it knows.

### Projects

A project is:

```json
{
	"id": "0b6c5f0e-6a51-4c0e-9d5e-0f3a2b1c4d5e",
	"fullName": "ice-core-review",
	"branch": "",
	"paused": null,
	"links": [{ "id": "<room id>", "name": "maya", "role": "edit", "own": true, "code": "<code>" }]
}
```

`role` is `"edit"` or `"view"`. Every project has one link with `own: true`, which its owner opens it with. `paused` is `null`, or the reason why the project cannot be opened.

| Request                                 | Body             | Answer                                                                                     |
| --------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------ |
| `GET /projects`                         |                  | `{ "projects": [...] }`, the person's own                                                  |
| `DELETE /projects/<id>`                 |                  | `204`. `409 unsaved` when the storage did not take the last edits; `?discard=1` drops them |
| `POST /projects/<id>/links`             | `{ name, role }` | `201` and the link. `409 too-many-links`                                                   |
| `PATCH /projects/<id>/links/<room id>`  | `{ role }`       | `204`                                                                                      |
| `DELETE /projects/<id>/links/<room id>` |                  | `204`                                                                                      |
| `POST /projects/<id>/own-link`          |                  | `201` and a new own link. The old one works until it is removed                            |

### Uploading a folder

| Request                          | Body             | Answer                                                                          |
| -------------------------------- | ---------------- | ------------------------------------------------------------------------------- |
| `POST /uploads`                  | `{ name }`       | `201` and `{ "id" }`. `409 name-taken`, `409 too-many-projects`, `400 bad-name` |
| `PUT /uploads/<id>/files/<path>` | the file's bytes | `204`. Each part of the path is URL encoded                                     |
| `POST /uploads/<id>/done`        |                  | `201` and the project                                                           |
| `DELETE /uploads/<id>`           |                  | `204`, and the files are gone                                                   |

The project appears in `GET /projects` after `done`.

### Links

A link is `texpile://join/<address>/<code>`. The code is 36 characters of `ABCDEFGHJKMNPQRSTVWXYZ23456789`. The app derives three values from it and sends the server the room id and the join proof. `apps/texpile-editor/src/lib/collab/e2e/keys.ts` in the [Texpile repository](https://github.com/texpile/texpile) shows how.

The room id is the link's `id`. The server also knows the code, because it has to read the text to save it.

### Editing

The app opens a WebSocket at `/session/<room id>` with the join proof as the subprotocol. The frames are those of a Texpile shared session, with the server in the place of the host: encrypted with the content key from the code, and carrying Yjs updates for the text. `apps/texpile-editor/src/lib/collab/protocol.ts` defines them, and `cloud/src/room/room.ts` is the server's side.

This part grows with the app. Build on `texpile-server.js` unless you are ready to follow it.

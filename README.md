# Texpile self-hosted server

Host [Texpile](https://github.com/texpile/texpile)'s shared projects on your own computer or server. A Texpile shared project, not to be confused with a shared session, is a way for people to collaborate permanently with a given link, like Overleaf, Google Docs, and other real-time online editors. [See more](https://texpile.com/docs/collaboration/shared-projects).

Texpile maintains a private, official implementation of shared projects. We recommend you consider using it first before trying to self-host.

This repository is not a complete product. Instead, it should be a very far along starting point for you to implement the self-hosting you wish to see.

Whoever runs the server can read every project on it.

Self-hosting is experimental.

## Build

You need [Git](https://git-scm.com), [pnpm](https://pnpm.io) and [Node.js](https://nodejs.org) 24 or newer.

```sh
git clone https://github.com/texpile/texpile-selfhost
cd texpile-selfhost
pnpm run setup
pnpm run build
```

The server is now in `dist`. You can copy that folder to another computer, which needs Node.js alone.

## Run

Let's say you want to add a user called Maya:

```sh
cd dist
node server.ts add-user maya
node server.ts
```

The first command prints a key for Maya. The second starts the server on `http://127.0.0.1:8799`. Maya enters the address and the key in Texpile, under **Add a server** in `Preferences › Collaboration`.

The [server guide](template/README.md) covers settings, HTTPS, people, files and backups. It is also in `dist`.

## Your own storage

The server keeps projects in folders. To keep them somewhere else, such as an S3 bucket or a WebDAV server, write four functions: `list`, `read`, `write` and `remove`. See [SPEC.md](template/SPEC.md).

## License

[AGPL-3.0](LICENSE). You may change this code freely, use it yourself, and share it privately with your group, as long as the group can get the source code too. If you share your project publicly, the source code must be open under AGPL.

The Texpile name and logo are trademarks of the Texpile project and are not covered by the license.

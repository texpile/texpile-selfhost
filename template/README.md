# Texpile server

A server for Texpile's shared projects that runs on your own computer. People open its projects in the Texpile desktop app.

Whoever runs the server can read every project on it.

## Start

You need [Node.js](https://nodejs.org) 24 or newer. There is nothing to install.

```sh
node server.ts add-user maya
node server.ts
```

The first command prints a key for Maya. The second starts the server on `http://127.0.0.1:8799`.

Maya opens `Preferences › Collaboration` in Texpile, enters the server's address and the key under **Add a server**, and makes a project with **New Shared Project** on the start screen. People who only join a project need its link and no key.

`server.ts` holds the settings:

| Field     | Default            | Description                                                                                 |
| --------- | ------------------ | ------------------------------------------------------------------------------------------- |
| `name`    | `"Texpile server"` | The name people see in Texpile                                                              |
| `port`    | `8799`             | The port to listen on                                                                       |
| `host`    | `"127.0.0.1"`      | The network address to listen on. The default answers programs on the same computer only    |
| `storage` | required           | Where the projects are kept. `folderStorage('projects')` keeps each one as a folder on disk |
| `data`    | `"data"`           | The server's own folder: keys, links and edits on their way to the storage                  |

## HTTPS

Texpile connects to other computers over HTTPS only. Put a web server in front that has a certificate for your domain. With [Caddy](https://caddyserver.com) the whole `Caddyfile` is:

```
texpile.example.org {
	reverse_proxy 127.0.0.1:8799
}
```

The server's address in Texpile is then `texpile.example.org`. It needs a domain or subdomain of its own, because an address with a path does not work.

With nginx, set `client_max_body_size 100m` for uploads and pass on the `Upgrade` and `Connection` headers for editing.

## People

| Command                           | What it does                                                    |
| --------------------------------- | --------------------------------------------------------------- |
| `node server.ts add-user maya`    | Prints a key for Maya. Run it again to replace the key          |
| `node server.ts remove-user maya` | Stops the key and Maya's own links. The projects and files stay |
| `node server.ts list-users`       | Lists who has a key and how many projects they have             |

All three work while the server runs. Keys are kept as hashes, so a lost key can only be replaced.

One person can have up to 20 projects with up to 50 links each. A file can have up to 100 MB.

## Files

With `folderStorage`, a project is the folder `projects/<person>/<project>`. You can edit the files there, use Git in the folder or sync it with another program. Changes appear in Texpile within a second, and edits to the same file are merged.

Texpile's edits reach the folder two minutes after the last one, every ten minutes during steady typing, and when the last person leaves. Until then they are in `data`, where they survive a crash or a restart.

## Backups

Back up `projects` and `data` together while the server is stopped. `data/code.key` unlocks the links in `data/server.sqlite`. Without it every link has to be made again.

## Your own storage

`storage` can be any place that keeps files, such as an S3 bucket or a WebDAV server. Write an object with four functions and pass it to `run` in place of `folderStorage`. [SPEC.md](SPEC.md) describes them, and `folderStorage.ts` is a complete example.

## License

AGPL-3.0. You can change and run the server for yourself freely. If you let other people use a changed version, offer them its source code.

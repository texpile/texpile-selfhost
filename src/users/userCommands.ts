import type { Users } from './users';

const HELP = `Commands:
  add-user <name>     make a key for somebody, or a new one in place of theirs
  remove-user <name>  their key stops working; their projects stay
  list-users          who has a key`;

export function runUserCommand(users: Users, [command, name = '']: string[]): void {
	if (command === 'add-user') {
		try {
			const key = users.add(name);
			console.log(`The key for ${name}, shown only now:\n\n${key}\n\nThey enter it in Texpile with this server's address.`);
		} catch (e) {
			console.log((e as Error).message);
			process.exitCode = 1;
		}
	} else if (command === 'remove-user') {
		const removed = users.remove(name);
		console.log(removed ? `The key of ${name} no longer works.` : `Nobody called ${name} has a key.`);
		if (!removed) process.exitCode = 1;
	} else if (command === 'list-users') {
		for (const u of users.list()) console.log(`${u.name}  ${u.projects} ${u.projects === 1 ? 'project' : 'projects'}`);
	} else {
		console.log(HELP);
		process.exitCode = 1;
	}
}

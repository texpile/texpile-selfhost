import { run } from './texpile-server.js';
import { folderStorage } from './folderStorage.ts';

await run({
	// what people see in Texpile
	name: 'My server',
	port: 8799,
	// where the projects are kept; write your own to keep them somewhere else, see SPEC.md
	storage: folderStorage('projects')
});

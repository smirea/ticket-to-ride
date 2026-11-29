import { COMMAND_HELP } from './commands';
import { isAlive, readActiveRun } from './paths';

const USAGE = `Usage: ./apps/playtest/play --as <player> [--json] <command>   (verify and bots need no --as)

  status                      your state packet: table, hand, tickets, new events, chat and legal commands
  do <expr...> [--no-bots]    make a move; bot seats then play until a person must act
  inspect board               claimed routes and mechanic boards
  inspect routes [filter]     routes: open, claimed, mine, a player id, or text in a route or city name
  inspect log [count]         the last journal entries
  chat <message>              post to the table chat
  bots                        let bot seats move until a person must act (after do --no-bots)
  verify                      replay the recording and check it matches the live game

Move expressions:
${COMMAND_HELP.replace(/^/gm, '  ')}`;

function fail(message: string, code = 1): never {
	console.error(message);
	process.exit(code);
}

const argv = process.argv.slice(2);
let player = '';
let json = false;
let stepBots = true;
const rest: string[] = [];
for (let index = 0; index < argv.length; index += 1) {
	const token = argv[index]!;
	if (token === '--as') player = argv[++index] ?? fail('--as needs a player id, e.g. --as p1.', 2);
	else if (token === '--json') json = true;
	else if (token === '--no-bots') stepBots = false;
	else if (token === '-h' || token === '--help') {
		console.log(USAGE);
		process.exit(0);
	} else rest.push(token);
}

const [command, ...args] = rest;
if (!command) fail(USAGE, 2);
if (command !== 'verify' && command !== 'bots' && !player) fail(`'${command}' needs --as <player>.\n\n${USAGE}`, 2);

const active = readActiveRun();
if (!active || !isAlive(active.pid)) {
	fail('No playtest daemon is running. Start one with ./apps/playtest/lab start --map <id> --players <n>.');
}

type Reply = { ok: boolean; text: string; data?: { problems?: string[] } & Record<string, unknown> };

async function request(path: string, init?: { body: Record<string, unknown> }): Promise<Reply> {
	const response = await fetch(
		`${active!.url}${path}`,
		init
			? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }
			: undefined,
	);
	return (await response.json()) as Reply;
}

const query = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;

let reply: Reply;
switch (command) {
	case 'status':
		reply = await request(`/status${query({ player })}`);
		break;
	case 'do':
		if (!args.length) fail('do needs a move expression, e.g. do draw deck.', 2);
		reply = await request('/do', { body: { player, expr: args.join(' '), stepBots } });
		break;
	case 'inspect':
		reply = await request(`/inspect${query({ player, q: args.join(' ') || 'board' })}`);
		break;
	case 'chat':
		if (!args.join(' ').trim()) fail('chat needs a message.', 2);
		reply = await request('/chat', { body: { player, text: args.join(' ') } });
		break;
	case 'bots':
		reply = await request('/bots', { body: {} });
		break;
	case 'verify':
		reply = await request('/verify', { body: {} });
		break;
	default:
		fail(`Unknown command '${command}'.\n\n${USAGE}`, 2);
}

console.log(json ? JSON.stringify(reply.data ?? reply, null, 2) : reply.text);
if (!reply.ok) process.exit(1);
if (reply.data?.problems?.length) process.exit(3);

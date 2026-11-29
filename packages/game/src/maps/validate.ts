import {
	MAP_CLAIM_MODES,
	MAP_COLORS,
	MAP_MECHANICS,
	MAP_NODE_TYPES,
	type MapConnection,
	type MapDefinition,
	type MapLink,
	type MapMechanic,
} from './types';

type Path = (string | number)[];
type Issues = { path: Path; message: string }[];
type Raw = Record<string, unknown>;

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const isRecord = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

class Checker {
	readonly issues: Issues = [];
	// Issues that leave the board untraversable; integrity checks run only without them, so a board with a merely
	// out-of-range value still reports its graph problems too.
	hard = 0;

	issue(path: Path, message: string, hard = false): void {
		this.issues.push({ path, message });
		if (hard) this.hard += 1;
	}

	object(value: unknown, path: Path, required: readonly string[], optional: readonly string[] = []): value is Raw {
		if (!isRecord(value)) {
			this.issue(path, 'Expected an object', true);
			return false;
		}
		for (const key of required) if (!(key in value)) this.issue([...path, key], 'Required', true);
		for (const key of Object.keys(value)) {
			if (!required.includes(key) && !optional.includes(key)) this.issue([...path, key], 'Unrecognized key');
		}
		return true;
	}

	array(value: unknown, path: Path, min = 0): value is unknown[] {
		if (!Array.isArray(value)) {
			this.issue(path, 'Expected an array', true);
			return false;
		}
		if (value.length < min) this.issue(path, `Expected at least ${min} items`);
		return true;
	}

	id(value: unknown, path: Path): void {
		if (typeof value !== 'string' || !ID.test(value)) this.issue(path, 'Expected a kebab-case id');
	}

	text(value: unknown, path: Path): void {
		if (typeof value !== 'string' || value.length === 0) this.issue(path, 'Expected a non-empty string');
	}

	int(value: unknown, path: Path, min: number, max = Number.MAX_SAFE_INTEGER): void {
		if (!isInt(value) || value < min || value > max) this.issue(path, `Expected an integer from ${min} to ${max}`);
	}

	number(value: unknown, path: Path, min: number, max: number): void {
		if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
			this.issue(path, `Expected a number from ${min} to ${max}`);
		}
	}

	oneOf(value: unknown, path: Path, options: readonly unknown[]): void {
		if (!options.includes(value)) this.issue(path, `Expected one of ${options.join(', ')}`);
	}

	optional(value: Raw, key: string, check: (value: unknown, path: Path) => void, path: Path): void {
		if (key in value) check(value[key], [...path, key]);
	}

	boolean(value: unknown, path: Path): void {
		if (typeof value !== 'boolean') this.issue(path, 'Expected a boolean');
	}
}

function checkShape(raw: unknown, c: Checker): raw is MapDefinition {
	if (
		!c.object(
			raw,
			[],
			[
				'schemaVersion',
				'id',
				'name',
				'image',
				'players',
				'mechanics',
				'regions',
				'companies',
				'nodes',
				'connections',
				'parallelGroups',
			],
		)
	) {
		return false;
	}
	const start = c.hard;
	c.oneOf(raw.schemaVersion, ['schemaVersion'], [1]);
	c.id(raw.id, ['id']);
	c.text(raw.name, ['name']);
	if (c.object(raw.image, ['image'], ['file', 'width', 'height'])) {
		c.oneOf(raw.image.file, ['image', 'file'], ['map.png']);
		c.int(raw.image.width, ['image', 'width'], 1);
		c.int(raw.image.height, ['image', 'height'], 1);
	}
	if (c.array(raw.players, ['players'], 1)) raw.players.forEach((count, i) => c.int(count, ['players', i], 2, 6));
	if (c.array(raw.mechanics, ['mechanics'])) {
		raw.mechanics.forEach((mechanic, i) => c.oneOf(mechanic, ['mechanics', i], MAP_MECHANICS));
	}
	if (c.array(raw.regions, ['regions'])) {
		raw.regions.forEach((region, i) => {
			const path = ['regions', i];
			if (!c.object(region, path, ['id', 'name'], ['extraRegionCountWhenComplete'])) return;
			c.id(region.id, [...path, 'id']);
			c.text(region.name, [...path, 'name']);
			c.optional(region, 'extraRegionCountWhenComplete', (value, p) => c.int(value, p, 1), path);
		});
	}
	if (c.array(raw.companies, ['companies'])) {
		raw.companies.forEach((company, i) => {
			if (!c.object(company, ['companies', i], ['id', 'name'])) return;
			c.id(company.id, ['companies', i, 'id']);
			c.text(company.name, ['companies', i, 'name']);
		});
	}
	if (c.array(raw.nodes, ['nodes'], 2)) raw.nodes.forEach((node, i) => checkNode(node, ['nodes', i], c));
	if (c.array(raw.connections, ['connections'], 1)) {
		raw.connections.forEach((connection, i) => checkConnection(connection, ['connections', i], c));
	}
	if (c.array(raw.parallelGroups, ['parallelGroups'])) {
		raw.parallelGroups.forEach((group, i) => {
			const path = ['parallelGroups', i];
			if (!c.object(group, path, ['id', 'limits'])) return;
			c.id(group.id, [...path, 'id']);
			if (!c.array(group.limits, [...path, 'limits'], 1)) return;
			group.limits.forEach((limit, j) => {
				if (!c.object(limit, [...path, 'limits', j], ['players', 'tracks'])) return;
				c.int(limit.players, [...path, 'limits', j, 'players'], 2, 6);
				c.int(limit.tracks, [...path, 'limits', j, 'tracks'], 1, 4);
			});
		});
	}
	return c.hard === start;
}

function checkNode(node: unknown, path: Path, c: Checker): void {
	const optional = ['region', 'port', 'capital', 'festivalGroup', 'passengers', 'merchandise'];
	if (!c.object(node, path, ['id', 'name', 'type', 'positions', 'connectivity'], optional)) return;
	c.id(node.id, [...path, 'id']);
	c.text(node.name, [...path, 'name']);
	c.oneOf(node.type, [...path, 'type'], MAP_NODE_TYPES);
	c.oneOf(node.connectivity, [...path, 'connectivity'], ['shared', 'separate']);
	if (c.array(node.positions, [...path, 'positions'], 1)) {
		node.positions.forEach((position, i) => {
			const at = [...path, 'positions', i];
			if (!c.object(position, at, ['x', 'y'])) return;
			c.number(position.x, [...at, 'x'], 0, 1);
			c.number(position.y, [...at, 'y'], 0, 1);
		});
	}
	c.optional(node, 'region', (value, p) => c.id(value, p), path);
	c.optional(node, 'festivalGroup', (value, p) => c.id(value, p), path);
	c.optional(node, 'port', (value, p) => c.boolean(value, p), path);
	c.optional(node, 'capital', (value, p) => c.boolean(value, p), path);
	c.optional(node, 'passengers', (value, p) => c.int(value, p, 1), path);
	c.optional(
		node,
		'merchandise',
		(value, p) => {
			if (c.array(value, p, 1)) value.forEach((item, i) => c.int(item, [...p, i], 1));
		},
		path,
	);
}

function checkLink(link: unknown, path: Path, c: Checker): void {
	if (!isRecord(link) || typeof link.type !== 'string') {
		c.issue(path, 'Expected a link with a type', true);
		return;
	}
	switch (link.type) {
		case 'car':
			if (c.object(link, path, ['type', 'color'], ['mountain'])) {
				c.oneOf(link.color, [...path, 'color'], MAP_COLORS);
				c.optional(link, 'mountain', (value, p) => c.boolean(value, p), path);
			}
			return;
		case 'locomotive':
		case 'ship':
		case 'pair':
			if (c.object(link, path, ['type', 'color'])) c.oneOf(link.color, [...path, 'color'], MAP_COLORS);
			return;
		case 'wave':
			if (c.object(link, path, ['type', 'color'])) c.oneOf(link.color, [...path, 'color'], ['gray']);
			return;
		case 'track-bed':
		case 'bullet-train':
			c.object(link, path, ['type']);
			return;
		default:
			c.issue([...path, 'type'], 'Unknown link type', true);
	}
}

function checkConnection(connection: unknown, path: Path, c: Checker): void {
	const required = ['id', 'start', 'end', 'startPosition', 'endPosition', 'links', 'claim'];
	const optional = [
		'parallelGroup',
		'tunnel',
		'bridgeToll',
		'cardBonus',
		'stockCompanies',
		'blocks',
		'wrap',
		'points',
		'technologyExempt',
		'cardSubstitution',
	];
	if (!c.object(connection, path, required, optional)) return;
	c.id(connection.id, [...path, 'id']);
	c.id(connection.start, [...path, 'start']);
	c.id(connection.end, [...path, 'end']);
	c.int(connection.startPosition, [...path, 'startPosition'], 0);
	c.int(connection.endPosition, [...path, 'endPosition'], 0);
	if (c.array(connection.links, [...path, 'links'], 1)) {
		connection.links.forEach((link, i) => checkLink(link, [...path, 'links', i], c));
	}
	c.oneOf(connection.claim, [...path, 'claim'], MAP_CLAIM_MODES);
	c.optional(connection, 'parallelGroup', (value, p) => c.id(value, p), path);
	c.optional(
		connection,
		'tunnel',
		(value, p) => {
			if (c.object(value, p, ['reveal'])) c.int(value.reveal, [...p, 'reveal'], 3, 6);
		},
		path,
	);
	c.optional(connection, 'bridgeToll', (value, p) => c.int(value, p, 1, 4), path);
	c.optional(connection, 'cardBonus', (value, p) => c.int(value, p, 1), path);
	for (const key of ['stockCompanies', 'blocks']) {
		c.optional(
			connection,
			key,
			(value, p) => {
				if (c.array(value, p, 1)) value.forEach((item, i) => c.id(item, [...p, i]));
			},
			path,
		);
	}
	c.optional(connection, 'wrap', (value, p) => c.oneOf(value, p, ['horizontal']), path);
	c.optional(connection, 'points', (value, p) => c.int(value, p, 0), path);
	c.optional(connection, 'technologyExempt', (value, p) => c.boolean(value, p), path);
	c.optional(
		connection,
		'cardSubstitution',
		(value, p) => {
			if (!c.object(value, p, ['cards', 'replaces'])) return;
			c.int(value.cards, [...p, 'cards'], 1);
			c.oneOf(value.replaces, [...p, 'replaces'], [1]);
		},
		path,
	);
}

function checkIntegrity(map: MapDefinition, c: Checker): void {
	const issue = (path: Path, message: string) => c.issue(path, message);
	const unique = (values: string[], path: Path) => {
		if (new Set(values).size !== values.length) issue(path, 'Values must be unique');
	};
	for (const key of ['nodes', 'connections', 'parallelGroups', 'regions', 'companies'] as const) {
		unique(
			map[key].map(item => item.id),
			[key],
		);
	}
	unique(map.players.map(String), ['players']);
	unique(map.mechanics, ['mechanics']);
	const nodes = new Map(map.nodes.map(node => [node.id, node]));
	const connections = new Map(map.connections.map(connection => [connection.id, connection]));
	const groups = new Map(map.parallelGroups.map(group => [group.id, group]));
	const regionIds = new Set(map.regions.map(region => region.id));
	const companyIds = new Set(map.companies.map(company => company.id));
	const requireMechanic = (condition: boolean, mechanic: MapMechanic, path: Path) => {
		if (condition && !map.mechanics.includes(mechanic)) issue(path, `Requires the ${mechanic} mechanic`);
	};
	map.nodes.forEach((node, i) => {
		unique(
			node.positions.map(position => `${position.x}:${position.y}`),
			['nodes', i, 'positions'],
		);
		requireMechanic(node.passengers !== undefined, 'passengers', ['nodes', i, 'passengers']);
		requireMechanic(node.merchandise !== undefined, 'merchandise', ['nodes', i, 'merchandise']);
		requireMechanic(node.festivalGroup !== undefined, 'festival-cards', ['nodes', i, 'festivalGroup']);
		requireMechanic(node.port === true, 'harbors', ['nodes', i, 'port']);
		if (node.region && !regionIds.has(node.region)) issue(['nodes', i, 'region'], 'Unknown region');
		for (let p = 0; p < node.positions.length; p += 1) {
			const connected = map.connections.some(
				connection =>
					(connection.start === node.id && connection.startPosition === p) ||
					(connection.end === node.id && connection.endPosition === p),
			);
			if (!connected) issue(['nodes', i, 'positions', p], 'Position has no connection');
		}
	});
	const physicalTracks = new Map<string, MapConnection>();
	const mode = (type: MapLink['type']) => (type === 'car' || type === 'locomotive' || type === 'wave' ? 'train' : type);
	map.connections.forEach((connection, i) => {
		const path = ['connections', i];
		unique(connection.stockCompanies ?? [], [...path, 'stockCompanies']);
		unique(connection.blocks ?? [], [...path, 'blocks']);
		const types = new Set(connection.links.map(link => link.type));
		if (new Set(connection.links.map(link => mode(link.type))).size > 1) {
			issue([...path, 'links'], 'Cannot mix transport modes on one track');
		}
		if (connection.claim === 'family-spaces' && (types.size !== 1 || !types.has('car'))) {
			issue([...path, 'links'], 'Family routes require car spaces');
		}
		if (
			connection.claim !== 'family-spaces' &&
			new Set(connection.links.flatMap(link => ('color' in link ? [link.color] : []))).size > 1
		) {
			issue([...path, 'links'], 'Only family routes can mix colors');
		}
		if (types.has('bullet-train') && connection.claim !== 'shared-bullet-train') {
			issue([...path, 'claim'], 'Bullet tracks must be shared');
		}
		if (connection.tunnel && [...types].some(type => type !== 'car' && type !== 'locomotive')) {
			issue([...path, 'tunnel'], 'Tunnels require train spaces');
		}
		requireMechanic(connection.tunnel !== undefined, 'tunnels', [...path, 'tunnel']);
		requireMechanic(connection.bridgeToll !== undefined, 'bridge-tolls', [...path, 'bridgeToll']);
		requireMechanic(connection.cardBonus !== undefined, 'card-bonuses', [...path, 'cardBonus']);
		requireMechanic(connection.stockCompanies !== undefined, 'stocks', [...path, 'stockCompanies']);
		requireMechanic(connection.blocks !== undefined || types.has('track-bed'), 'track-beds', path);
		requireMechanic(connection.wrap !== undefined, 'world-wrap', [...path, 'wrap']);
		requireMechanic(types.has('ship'), 'ships', [...path, 'links']);
		requireMechanic(types.has('pair'), 'pair-routes', [...path, 'links']);
		requireMechanic(types.has('wave') || types.has('locomotive'), 'ferries', [...path, 'links']);
		requireMechanic(types.has('bullet-train'), 'bullet-trains', [...path, 'links']);
		requireMechanic(connection.claim === 'family-spaces', 'family-routes', [...path, 'claim']);
		requireMechanic(
			connection.links.some(link => link.type === 'car' && link.mountain === true),
			'mountains',
			[...path, 'links'],
		);
		requireMechanic(connection.technologyExempt !== undefined, 'technology', [...path, 'technologyExempt']);
		const signature = JSON.stringify([
			[`${connection.start}:${connection.startPosition}`, `${connection.end}:${connection.endPosition}`].sort(),
			connection.links.map(link => JSON.stringify(link)).sort(),
			connection.wrap ?? null,
		]);
		const duplicate = physicalTracks.get(signature);
		if (duplicate && (!connection.parallelGroup || duplicate.parallelGroup !== connection.parallelGroup)) {
			issue(path, `Duplicate track outside a parallel group: ${duplicate.id}`);
		}
		physicalTracks.set(signature, connection);
		for (const end of ['start', 'end'] as const) {
			const node = nodes.get(connection[end]);
			if (!node) issue([...path, end], 'Unknown node');
			else if (connection[`${end}Position`] >= node.positions.length) {
				issue([...path, `${end}Position`], 'Unknown node position');
			}
		}
		if (
			connection.start === connection.end &&
			(connection.startPosition === connection.endPosition || nodes.get(connection.start)?.connectivity !== 'separate')
		) {
			issue(path, 'A self connection must join distinct, separate positions');
		}
		if (connection.parallelGroup && !groups.has(connection.parallelGroup)) {
			issue([...path, 'parallelGroup'], 'Unknown parallel group');
		}
		for (const company of connection.stockCompanies ?? []) {
			if (!companyIds.has(company)) issue([...path, 'stockCompanies'], 'Unknown company');
		}
		for (const blocked of connection.blocks ?? []) {
			if (blocked === connection.id || !connections.get(blocked)?.blocks?.includes(connection.id)) {
				issue([...path, 'blocks'], 'Crossing conflicts must reference another connection symmetrically');
			}
		}
		if (connection.claim === 'shared-bullet-train' && connection.links.some(link => link.type !== 'bullet-train')) {
			issue([...path, 'links'], 'Shared bullet routes require bullet-train spaces');
		}
	});
	map.parallelGroups.forEach((group, i) => {
		const path = ['parallelGroups', i];
		const members = map.connections.filter(connection => connection.parallelGroup === group.id);
		if (members.length < 2) issue(path, 'A parallel group needs at least two tracks');
		if (new Set(members.map(member => member.links.length)).size > 1) {
			issue(path, 'Parallel tracks must have equal lengths');
		}
		const pairs = members.map(member =>
			[`${member.start}:${member.startPosition}`, `${member.end}:${member.endPosition}`].sort().join('/'),
		);
		if (new Set(pairs).size > 1) issue(path, 'Parallel tracks must share physical endpoints');
		unique(
			group.limits.map(limit => String(limit.players)),
			[...path, 'limits'],
		);
		if (
			group.limits.length !== map.players.length ||
			group.limits.some(limit => !map.players.includes(limit.players))
		) {
			issue([...path, 'limits'], 'Specify a limit for every supported player count');
		}
		if (group.limits.some(limit => limit.tracks > members.length)) {
			issue([...path, 'limits'], 'Track limit exceeds group size');
		}
	});
}

/** Every problem with a map.json board, as `path: message` lines; empty when the board is valid. */
export function mapIssues(raw: unknown): string[] {
	const c = new Checker();
	if (checkShape(raw, c)) checkIntegrity(raw, c);
	return c.issues.map(({ path, message }) => (path.length ? `${path.join('.')}: ${message}` : message));
}

export function parseMapDefinition(raw: unknown): MapDefinition {
	const issues = mapIssues(raw);
	if (issues.length) throw new Error(`Invalid map definition:\n${issues.join('\n')}`);
	return structuredClone(raw) as MapDefinition;
}

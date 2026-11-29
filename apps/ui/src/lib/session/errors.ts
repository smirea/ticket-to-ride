/** A room request that did not go through. A 4xx `status` is a refusal; anything else may be tried again. */
export class RoomApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

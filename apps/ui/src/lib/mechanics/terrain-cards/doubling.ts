import { viewDoublingTerms, viewReject, viewRoutePayments, type PlayerView, type Route } from '@repo/game';

// Whether some payment the viewer could choose still leaves room to double the route.
export function canDouble(view: PlayerView, route: Route): boolean {
	if (!view.viewerId) return false;
	const options = { terrain: { locomotives: viewDoublingTerms(view, route).minLocomotives } };
	return viewRoutePayments(view, route.id).some(
		payment =>
			viewReject(view, {
				type: 'claim-route',
				playerId: view.viewerId!,
				routeId: route.id,
				paymentColor: payment.paymentColor,
				locomotives: payment.locomotives,
				options,
			}) === null,
	);
}

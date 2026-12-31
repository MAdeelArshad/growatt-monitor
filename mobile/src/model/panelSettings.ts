import {averagePanelWatts, type PanelCounts} from '../../../server/panel-counts';

export type SolarInput = keyof PanelCounts;
export type PanelRatings = Record<SolarInput, number | null>;
export interface PanelSettings extends PanelCounts {
  ratedWatts?: PanelRatings; // Count-only settings were saved by earlier versions.
}

function validRating(value: unknown) {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value > 0);
}

export function validRatings(ratings: PanelRatings) {
  return !!ratings && validRating(ratings.pv1) && validRating(ratings.pv2);
}

export function stringPerformance(powerW: unknown, input: SolarInput, settings: PanelSettings) {
  const averageW = typeof powerW === 'number' && powerW >= 0
    ? averagePanelWatts(powerW, settings[input]) : null;
  const rating = settings.ratedWatts?.[input];
  const fraction = averageW !== null && rating && validRating(rating) ? averageW / rating : null;
  return {averageW, ratedFraction: fraction !== null && Number.isFinite(fraction) ? fraction : null};
}

import type { Rgb } from "./math";

/**
 * Light is linear here, so these are not the theme's tokens but the lamps that look like them.
 * Each keeps the app's meaning: blue is an agent at work, green has shipped, red has failed, and
 * amber is only ever for the person.
 */
export const BLUE: Rgb = [0.13, 0.45, 1];
export const ARC: Rgb = [0.2, 0.52, 1];
export const SEARCHLIGHT: Rgb = [0.22, 0.55, 1];
export const GREEN: Rgb = [0.36, 1, 0.6];
export const EXIT: Rgb = [0.06, 1, 0.32];
export const RED: Rgb = [1, 0.05, 0.03];
export const AMBER: Rgb = [1, 0.46, 0.075];
export const WHITE: Rgb = [0.86, 0.94, 1];
/** The lamps people work by: the warm white of a bulb, much paler than amber, which waits for you. */
export const HOUSE: Rgb = [1, 0.64, 0.32];
/** The same by day, where light is pigment: hardly a colour, or it would be amber. */
export const HOUSE_BY_DAY: Rgb = [1, 0.9, 0.76];

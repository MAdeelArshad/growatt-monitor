// Display codes from the MOD 10–15KTL3-X manual, section 13. Warnings and faults
// have separate number spaces. Keep the original main/subcode on every event.
const faultDescriptions: Record<number, string> = {
  200: 'Arc-fault detection', 201: 'Excess leakage current', 202: 'High PV input voltage',
  203: 'Low PV insulation resistance', 300: 'Grid voltage outside limits',
  301: 'AC terminal polarity', 302: 'Grid connection lost', 303: 'Neutral or earth fault',
  304: 'Grid frequency outside limits', 305: 'Inverter overload', 306: 'Current transformer polarity',
  307: 'Current transformer communication', 308: 'Pairing timed out',
  400: 'DC injection offset', 401: 'High DC voltage', 402: 'Excess DC output current',
  403: 'Unbalanced phase currents', 404: 'DC bus measurement', 405: 'Grid relay',
  406: 'Model initialization', 407: 'Inverter self-test', 408: 'High internal temperature',
  409: 'DC bus voltage', 410: 'Voltage measurements disagree', 411: 'Internal communication',
  412: 'Temperature sensor connection', 413: 'Power transistor drive',
  414: 'Nonvolatile memory', 415: 'Internal PV power test', 416: 'Overcurrent protection',
  417: 'Grid voltage measurements disagree', 418: 'Firmware versions differ',
  419: 'Leakage current measurements disagree', 420: 'Residual-current monitor',
  421: 'Logic controller', 422: 'Measurement inconsistency', 425: 'Arc detector self-test',
};
const warningDescriptions: Record<number, string> = {
  200: 'PV string warning', 201: 'String PID connector detection', 202: 'DC surge protection',
  203: 'PV circuit short', 204: 'Dry-contact circuit', 205: 'PV boost driver',
  206: 'AC surge protection', 207: 'USB overcurrent', 208: 'Open DC fuse',
  209: 'High DC input voltage', 210: 'PV polarity', 300: 'Grid supply unavailable',
  301: 'Grid voltage outside limits', 302: 'Grid frequency outside limits', 303: 'Backup output overload',
  304: 'Current transformer connection', 305: 'Current transformer polarity or grounding',
  306: 'Current transformer data missing', 307: 'Communication warning',
  400: 'Fan operation', 401: 'Meter communication', 402: 'Optimizer communication',
  403: 'PV string communication', 404: 'Nonvolatile memory', 405: 'Firmware versions differ',
  406: 'Boost converter',
};
export function describeCode(kind: 'fault' | 'warning', code: number): string {
  const descriptions = kind === 'fault' ? faultDescriptions : warningDescriptions;
  return descriptions[code] ?? 'Unmapped device code';
}

import type { DeviceGroup } from './types';

export const ratedAcKw = 10;

export const nameplate: DeviceGroup = {
  id: 'nameplate',
  title: 'Nameplate ratings',
  source: 'Growatt MOD 10KTL3-X · Equipment label',
  at: null,
  rows: [
    {label:'Rated AC output', value:ratedAcKw, unit:'kW'}, {label:'Maximum apparent output', value:11, unit:'kVA'},
    {label:'Grid connection', value:'Three-phase + neutral + earth'}, {label:'Nominal AC voltage', value:'230 / 400', unit:'V'},
    {label:'Maximum AC current', value:16.7, unit:'A'}, {label:'Nominal grid frequency', value:'50 / 60',unit:'Hz'},
    {label:'Maximum PV voltage',value:1100,unit:'V'}, {label:'MPPT range',value:'140–1,000',unit:'V'},
    {label:'Nominal PV voltage',value:580,unit:'V'}, {label:'Maximum input current',value:'13 A × 2'},
    {label:'PV short-circuit current',value:'16 A × 2'}, {label:'Power factor range',value:'0.8 leading to 0.8 lagging'},
    {label:'Enclosure rating',value:'IP66'}, {label:'Safety class',value:'Class I'},
    {label:'Ambient operating range',value:'−25 to +60',unit:'°C'}, {label:'Arc-fault protection',value:'Integrated AFCI'},
  ],
};

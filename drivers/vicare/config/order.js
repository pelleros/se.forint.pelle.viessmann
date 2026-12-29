/*
 *
 *  Copyright (C) 2024 Per Rosengren
 *  This file is part of se.forint.pelle.viessmann project.
 *
 *  se.forint.pelle.viessmann project is free software: you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation, either version 3 of the License, or
 *  (at your option) any later version.
 *
 *  se.forint.pelle.viessmann project is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with se.forint.pelle.viessmann project.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

// @ts-check

'use strict';

// Two orders, for newly paired devices. Existing devices keep the order they have: Homey shows
// capabilities in the order they were added. The maintenance action "Sort values"
// (capabilitySort.js) gives an existing device this order when the user asks for it.
//
// PATHS: the order of the feature paths in PATHS, which is also the order of the poll filter and
// the order in which values are read. These are the paths of 1.0.16, in their order then. A path
// that is not listed here comes after them, in the order of MODULES in index.js and then of its
// module's PATHS, so a new theme module or path needs no change here.
//
// CAPABILITIES: the order in which a newly paired device gets its capabilities, and so the order
// of the controls and values on its tile, as groups: the controls (the thermostat first), every
// temperature, programs and hot water values, the status of the whole heating system, one block
// per component (compressor, burner, heating rod, fuel cell) with its values together, pumps,
// energy and efficiency. An entry is a capability ID, or a prefix ending in `*`. A capability
// takes the place of its exact entry; otherwise of the first prefix that matches it.
// Capabilities that match nothing come last (diagnostics), and capabilities with the same place
// keep the order of PATHS. A new capability usually needs no change here: it lands in the group
// of its prefix.

const PATHS = Object.freeze([
  'HOT_WATER_TEMP',
  'HOT_WATER_TARGET',
  'HOT_WATER_TARGET_2',
  'HEATING_CIRCUIT_0_TARGET',
  'HOT_WATER_CHARGE',
  'HEATING_CIRCUIT_0_MODE',
  'OUTSIDE_TEMP',
  'HEATING_CIRCUIT_0_ROOM_TEMPERATURE',
  'HEATING_CIRCUIT_0_TEMPERATURE',
  'HEATING_CIRCUIT_0_SUPPLY_TEMPERATURE',
  'BUFFER_TEMP',
  'BUFFER_TEMP_TOP',
  'RETURN_TEMP',
  'PRIMARY_CIRCUIT_SUPPLY_TEMP',
  'PRIMARY_CIRCUIT_RETURN_TEMP',
  'SECONDARY_CIRCUIT_SUPPLY_TEMP',
  'BOILER_TEMPERATURE_MAIN',
  'BOILER_COMMON_SUPPLY_TEMP',
  'COMPRESSOR',
  'COMPRESSOR_STATS',
  'COMPRESSOR_POWER',
  'COP_TOTAL',
  'COP_HEATING',
  'COP_DHW',
  'BURNER',
  'BURNER_MODULATION',
  'BURNER_STATS',
  'FUEL_CELL_RETURN_TEMP',
  'FUEL_CELL_SUPPLY_TEMP',
  'FUEL_CELL_STATS',
  'FUEL_CELL_PHASE',
  'FUEL_CELL_MODE',
]);

const CAPABILITIES = Object.freeze([
  // 1. Controls: the heating thermostat's set point first, operating mode and program, the
  //    program set points, hot water (which set point Homey's apps preselect is up to them: see
  //    docs/ARCHITECTURE.md)
  'target_temperature',
  'thermostat_mode',
  'thermostat_mode.heating',
  'thermostat_mode.heatingProgram',
  'target_temperature.heating',
  'target_temperature.heatingComfort',
  'target_temperature.heatingReduced',
  'thermostat_mode.fuelCell',
  'target_temperature.hotWater',
  'target_temperature.hotWater2',
  'thermostat_mode.hotWaterOneTimeCharge',
  'thermostat_mode.hotWater',
  // 2. Every temperature, first among the values: room, hot water (cylinder sensors, solar),
  //    outside, the heating circuit (set point, supply, return) and buffer, primary and secondary
  //    circuit, boiler, then the components' own (compressor, fuel cell)
  'measure_temperature',
  'measure_temperature.circuit0_room',
  'measure_temperature.hotWater',
  'measure_temperature.hotWaterTop',
  'measure_temperature.hotWaterMiddle',
  'measure_temperature.hotWaterBottom',
  'measure_temperature.solarHotWater',
  'measure_temperature.solarCollector',
  'measure_temperature.outside',
  'measure_temperature.circuit0',
  'measure_temperature.circuit0_supply',
  'measure_temperature.return',
  'measure_temperature.buffer',
  'measure_temperature.supply',
  'measure_temperature.primaryReturn',
  'measure_temperature.secondarySupply',
  'measure_temperature.boiler_main',
  'measure_temperature.boilerCommonSupply',
  'measure_temperature.compressorInlet',
  'measure_temperature.compressorOutlet',
  'measure_temperature.compressorAmbient',
  'measure_temperature.fuelCellSupply',
  'measure_temperature.fuelCellReturn',
  'measure_temperature.*',
  // 3. Programs and hot water that are no controls: holiday, the heating curve (hidden), hot water
  //    charging and hysteresis
  'measure_holiday_active',
  'measure_curve_number*',
  'measure_dhw_active*',
  'target_hysteresis.hotWater',
  // 4. Status of the whole heating system: what it is doing now, problems, frost protection
  'measure_heating_active',
  'measure_operating_state',
  'measure_status_text',
  'alarm_*',
  'measure_frost_active*',
  // 5. One block per component: running, load or modulation, starts today, yesterday and in
  //    the last hour, run time per start, the counters (their temperatures are in 2)
  'measure_compressor_active',
  'measure_compressor_number.compressorModulation',
  'measure_compressor_number.compressorStartsToday',
  'measure_compressor_number.compressorStartsYesterday',
  'measure_compressor_number.compressorStartsLastHour',
  'measure_compressor_number.compressorRuntimePerStartYesterday',
  'measure_compressor_number.compressorHours',
  'measure_compressor_number.compressorStarts',
  'measure_compressor_number*',
  'measure_burner_active',
  'measure_burner_number.burnerModulation',
  'measure_burner_number.burnerStartsToday',
  'measure_burner_number.burnerStartsYesterday',
  'measure_burner_number.burnerStartsLastHour',
  'measure_burner_number.burnerRuntimePerStartYesterday',
  'measure_burner_number.burnerHours',
  'measure_burner_number.burnerStarts',
  'measure_burner_number*',
  'measure_heatingrod_active',
  'measure_heatingrod_number.heatingRodHours',
  'measure_heatingrod_number.heatingRodStarts',
  'measure_heatingrod_number*',
  'measure_fuelcell_active',
  'measure_fuelcell_phase',
  'measure_fuelcell_number.operationHours',
  'measure_fuelcell_number.productionHours',
  'measure_fuelcell_number.productionStarts',
  'measure_fuelcell_number*',
  // 6. Pumps, the primary circuit's speed, pressure and flow
  'measure_pump_active*',
  'measure_speed_number*',
  'measure_pressure.system',
  'measure_pressure.refrigerantHigh',
  'measure_pressure.refrigerantLow',
  'measure_pressure*',
  'measure_flow_number*',
  // 7. Energy and efficiency of the whole heating system: power, heat output, consumption, solar
  //    yield, COP, SPF
  'measure_power*',
  'measure_heat_output',
  'meter_*',
  'measure_electricity_today*',
  'measure_electricity_yesterday*',
  'measure_gas_today*',
  'measure_gas_yesterday*',
  'measure_solar_today',
  'measure_solar_yesterday',
  'measure_cop_number*',
  'measure_spf_number*',
  // 8. Everything else (diagnostics, the maintenance actions) comes after these
]);

module.exports = Object.freeze({ PATHS, CAPABILITIES });

/**
 * What Ex1 ("Track The Move") requires of the DDL, independent of any SQL dialect: the entities of the brief, the
 * relationships that need a foreign key, and the constraints the tables must enforce. exercises/ex1/ddl-checks.ts
 * compares a student's catalog against it. The grader signs it off (docs/signoff/ex1.md).
 */

export interface Entity {
  name: string;
  /** Hebrew name, shown in comment details. */
  title: string;
  /** Table names that mean this entity; both sides are compared after tableKey() (ddl-checks.ts). */
  aliases: string[];
  /**
   * The supertype of this subtype. The subtype's columns may live in the supertype's table (one table for the whole
   * ISA hierarchy), and when every subtype has its own table the supertype needs none (subtype tables only).
   */
  optionalIfMergedInto?: string;
  /** Columns of the supertype's table that show the merge. */
  mergedColumns?: RegExp;
}

/** The child table must have a foreign key to the parent table. */
export interface Relationship {
  child: string;
  parent: string;
}

/** `column` patterns are matched against the column names of the entity's table; `title` (Hebrew) is shown in comment details. */
export type Rule =
  /** A list of allowed values. `values` holds every accepted spelling (Hebrew, English, the reference's codes). */
  | { kind: 'enum'; entity: string; title: string; column: RegExp; values: string[] }
  | { kind: 'range'; entity: string; title: string; column: RegExp; min: number; max: number }
  /** One column compared with another, e.g. start before end. */
  | { kind: 'compare'; entity: string; title: string; columns: [RegExp, RegExp] }
  /** An automatic running number (IDENTITY). */
  | { kind: 'identity'; entity: string };

export interface Model {
  entities: Entity[];
  relationships: Relationship[];
  rules: Rule[];
}

const LICENSE_TYPES = ['A', 'B', 'C', 'D'];

export const model: Model = {
  entities: [
    { name: 'Fleet', title: 'צי רכב', aliases: ['fleet', 'vehiclefleet', 'carfleet', 'fleetofvehicle', 'צי', 'צי רכב'] },
    { name: 'Manufacturer', title: 'יצרן', aliases: ['manufacturer', 'manufacture', 'maker', 'producer', 'יצרן'] },
    { name: 'OilType', title: 'סוג שמן', aliases: ['oiltype', 'oil', 'typeofoil', 'סוג שמן', 'שמן'] },
    { name: 'Vehicle', title: 'רכב', aliases: ['vehicle', 'car', 'רכב'] },
    {
      name: 'FuelVehicle',
      title: 'רכב דלק',
      aliases: ['fuelvehicle', 'fuelcar', 'gasvehicle', 'petrolvehicle', 'רכב דלק'],
      optionalIfMergedInto: 'Vehicle',
      mergedColumns: /fuel|oil/i,
    },
    {
      name: 'ElectricVehicle',
      title: 'רכב חשמלי',
      aliases: ['electricvehicle', 'electriccar', 'ev', 'רכב חשמלי'],
      optionalIfMergedInto: 'Vehicle',
      mergedColumns: /battery|range/i,
    },
    { name: 'Sensor', title: 'חיישן', aliases: ['sensor', 'חיישן'] },
    { name: 'Driver', title: 'נהג', aliases: ['driver', 'נהג'] },
    { name: 'Assignment', title: 'שיוך נהג לרכב', aliases: ['associateto', 'assignment', 'drivervehicle', 'vehicledriver', 'assigned', 'assign', 'שיוך'] },
    { name: 'Trip', title: 'נסיעה', aliases: ['trip', 'journey', 'ride', 'נסיעה'] },
    { name: 'DataSample', title: 'נתון', aliases: ['datum', 'data', 'sample', 'datasample', 'telemetry', 'telemetrydata', 'reading', 'נתון', 'דגימה'] },
    { name: 'Road', title: 'כביש', aliases: ['road', 'כביש'] },
    { name: 'Section', title: 'מקטע', aliases: ['sectionofroad', 'section', 'roadsection', 'segment', 'roadsegment', 'sectioninroad', 'מקטע'] },
    { name: 'TripInSection', title: 'נסיעה במקטע', aliases: ['tripinsection', 'tripsection', 'tripsegment', 'tripinsegment', 'נסיעה במקטע'] },
    { name: 'Event', title: 'אירוע', aliases: ['event', 'אירוע'] },
  ],
  relationships: [
    { child: 'Vehicle', parent: 'Fleet' },
    { child: 'Vehicle', parent: 'Manufacturer' },
    { child: 'FuelVehicle', parent: 'Vehicle' },
    { child: 'FuelVehicle', parent: 'OilType' },
    { child: 'ElectricVehicle', parent: 'Vehicle' },
    { child: 'Sensor', parent: 'Vehicle' },
    { child: 'Assignment', parent: 'Driver' },
    { child: 'Assignment', parent: 'Vehicle' },
    { child: 'Trip', parent: 'Vehicle' },
    { child: 'Trip', parent: 'Driver' },
    { child: 'DataSample', parent: 'Trip' },
    { child: 'Section', parent: 'Road' },
    { child: 'TripInSection', parent: 'Trip' },
    { child: 'TripInSection', parent: 'Section' },
    { child: 'Event', parent: 'TripInSection' },
  ],
  rules: [
    {
      kind: 'enum',
      entity: 'Fleet',
      title: 'מחוז',
      column: /district|region|area|מחוז/i,
      values: [
        ...['צפון', 'חיפה', 'תל אביב', 'ת"א', 'מרכז', 'המרכז', 'ירושלים', 'דרום', 'הדרום', 'יהודה ושומרון', 'יו"ש', 'איו"ש'],
        ...['North', 'Haifa', 'Tel Aviv', 'Center', 'Central', 'Centre', 'Jerusalem', 'South', 'Judea and Samaria', 'Judea & Samaria'],
        ...['N', 'H', 'T', 'C', 'J', 'S', 'Y'],
      ],
    },
    { kind: 'enum', entity: 'Vehicle', title: 'סוג רישיון נדרש', column: /licen/i, values: LICENSE_TYPES },
    { kind: 'enum', entity: 'Driver', title: 'סוג רישיון', column: /licen.*type|type.*licen/i, values: LICENSE_TYPES },
    {
      kind: 'enum',
      entity: 'FuelVehicle',
      title: 'סוג דלק',
      column: /fuel/i,
      values: [
        ...['95', '96', '98', 'diesel', 'gas', 'octane 95', 'octane 96', 'octane 98', 'LPG'],
        ...['אוקטן 95', 'אוקטן 96', 'אוקטן 98', 'סולר', 'גז'],
        ...['O5', 'O6', 'O8', 'G'],
      ],
    },
    {
      kind: 'enum',
      entity: 'Road',
      title: 'סוג כביש',
      column: /type/i,
      values: [
        ...['כביש ארצי ראשי', 'כביש ארצי', 'כביש אזורי', 'כביש מקומי', 'ארצי ראשי', 'ארצי', 'אזורי', 'מקומי'],
        ...['main national', 'national', 'regional', 'local'],
        ...['C', 'M', 'D', 'L'],
      ],
    },
    {
      kind: 'enum',
      entity: 'Event',
      title: 'סוג אירוע',
      column: /type/i,
      values: [
        ...['סטייה מנתיב', 'סטיה מנתיב', 'תאונה', 'האצה רגעית', 'האצה', 'בלימת פתע', 'בלימה'],
        ...['lane departure', 'lane deviation', 'accident', 'sudden acceleration', 'acceleration', 'sudden braking', 'hard braking', 'braking'],
        ...['A', 'D', 'S', 'B'],
      ],
    },
    { kind: 'range', entity: 'Event', title: 'ציון חומרה 1–5', column: /sever/i, min: 1, max: 5 },
    { kind: 'compare', entity: 'Trip', title: 'מועד התחלה לפני מועד סיום', columns: [/start/i, /end/i] },
    { kind: 'identity', entity: 'Trip' },
  ],
};

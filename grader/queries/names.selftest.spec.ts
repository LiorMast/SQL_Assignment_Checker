import { expect, test } from '@playwright/test';
import { rejectedNames, renameRejected, type RefSchema } from './names';

const SCHEMA: RefSchema = {
  tables: [
    { name: 'tblVehicle', columns: ['licensePlate', 'manufactureYear', 'noOfSeats', 'licenseType', 'fleeNo', 'manufacturerNo'] },
    { name: 'tblVehicleFleet', columns: ['fleetNo', 'establishDate', 'district'] },
    { name: 'tblSensor', columns: ['sensorNo', 'producationDate', 'licensePlate', 'installationDate'] },
    { name: 'tblDriver', columns: ['ID', 'firstName', 'lastName', 'licenseType'] },
  ],
};
const none = { tables: [], columns: [] };

test('the names SQL Server rejected are read from its messages, without a schema', () => {
  expect(rejectedNames("Invalid object name 'dbo.Vehicles'.\nInvalid column name 'fleetNo'.\nInvalid column name 'prodDate'.")).toEqual({
    tables: ['Vehicles'],
    columns: ['fleetNo', 'prodDate'],
  });
  expect(rejectedNames("Incorrect syntax near 'FROM'.")).toEqual(none);
});

test('a table name close to a reference table is renamed wherever it is a name', () => {
  const sql = "SELECT Vehicles.licensePlate FROM Vehicles JOIN tblVehicleFleet F ON Vehicles.fleeNo = F.fleetNo WHERE F.district = 'Vehicles'";
  const out = renameRejected(sql, { tables: ['Vehicles'], columns: [] }, SCHEMA, []);
  expect(out.sql).toBe("SELECT tblVehicle.licensePlate FROM tblVehicle JOIN tblVehicleFleet F ON tblVehicle.fleeNo = F.fleetNo WHERE F.district = 'Vehicles'");
  expect(out.renames).toEqual([{ from: 'Vehicles', to: 'tblVehicle', by: 'match' }]);
  expect(out.unresolved).toEqual([]);
});

test("a qualified column is renamed only where its table lacks it: V.fleetNo becomes fleeNo, F.fleetNo stays", () => {
  const sql = 'SELECT V.licensePlate, F.fleetNo\nFROM tblVehicle AS V INNER JOIN tblVehicleFleet F ON V.fleetNo = F.fleetNo';
  const out = renameRejected(sql, { tables: [], columns: ['fleetNo'] }, SCHEMA, []);
  expect(out.sql).toBe('SELECT V.licensePlate, F.fleetNo\nFROM tblVehicle AS V INNER JOIN tblVehicleFleet F ON V.fleeNo = F.fleetNo');
  expect(out.renames).toEqual([{ from: 'fleetNo', to: 'fleeNo', table: 'tblVehicle', by: 'match' }]);
});

test('an unqualified column takes the close name of a table of the query; a comma join lists its tables too', () => {
  const out = renameRejected('SELECT sensorNo, productionDate FROM tblSensor S, tblVehicle V WHERE S.licensePlate = V.licensePlate', { tables: [], columns: ['productionDate'] }, SCHEMA, []);
  expect(out.sql).toBe('SELECT sensorNo, producationDate FROM tblSensor S, tblVehicle V WHERE S.licensePlate = V.licensePlate');
  expect(out.renames).toEqual([{ from: 'productionDate', to: 'producationDate', table: 'tblSensor', by: 'match' }]);
});

test("the AI's map wins over the closest name; an entry naming nothing in the reference schema is not used", () => {
  const ai = [
    { name: 'prodDate', table: 'tblSensor', means: 'producationDate' },
    { name: 'fleetNo', table: 'tblVehicle', means: 'noSuchColumn' },
  ];
  const out = renameRejected('SELECT S.prodDate FROM tblSensor S JOIN tblVehicle V ON V.fleetNo = 1', { tables: [], columns: ['prodDate', 'fleetNo'] }, SCHEMA, ai);
  expect(out.sql).toBe('SELECT S.producationDate FROM tblSensor S JOIN tblVehicle V ON V.fleeNo = 1');
  expect(out.renames).toEqual([
    { from: 'prodDate', to: 'producationDate', table: 'tblSensor', by: 'ai' },
    { from: 'fleetNo', to: 'fleeNo', table: 'tblVehicle', by: 'match' },
  ]);
  const table = renameRejected('SELECT * FROM Cars', { tables: ['Cars'], columns: [] }, SCHEMA, [{ name: 'Cars', means: 'tblVehicle' }]);
  expect(table.sql).toBe('SELECT * FROM tblVehicle');
  expect(table.renames).toEqual([{ from: 'Cars', to: 'tblVehicle', by: 'ai' }]);
});

test('a name with two equally close candidates, or none, stays as it is and is reported', () => {
  const schema: RefSchema = { tables: [{ name: 'A', columns: ['dateA'] }, { name: 'B', columns: ['dateB'] }] };
  const out = renameRejected('SELECT dates, FleetName FROM A JOIN B ON 1 = 1', { tables: [], columns: ['dates', 'FleetName'] }, schema, []);
  expect(out.sql).toBe('SELECT dates, FleetName FROM A JOIN B ON 1 = 1');
  expect(out.renames).toEqual([]);
  expect(out.unresolved).toEqual(['dates', 'FleetName']);
});

test('strings, comments, [quoted] names and column aliases after AS are handled as such', () => {
  const sql = "SELECT V.[fleetNo] AS fleetNo, 'fleetNo' AS t -- fleetNo here\nFROM tblVehicle V /* V.fleetNo */";
  const out = renameRejected(sql, { tables: [], columns: ['fleetNo'] }, SCHEMA, []);
  expect(out.sql).toBe("SELECT V.[fleeNo] AS fleetNo, 'fleetNo' AS t -- fleetNo here\nFROM tblVehicle V /* V.fleetNo */");
});

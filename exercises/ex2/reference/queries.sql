-- Exercise 2: the course staff's queries ("פתרון מטלה 2.doc"), one block per answer, run on Exercise 1's schema
-- (exercises/ex1/reference/schema.sql) and the test data (data.sql). Fixed from the document (docs/signoff/ex2.md):
--   q1a: the end of the trip is EndDate (the document compares with eventDateTime, so it never finds an event).
--   q1b: the columns are those the brief asks for (the document adds the vehicle's manufactureYear: a variant below).
--   q2:  the fleet has no name column; its number and district are returned (the document returns establishDate as one).
--   q3:  the driver's licenseType is returned, as the brief asks (the document leaves it out).
-- A variant (`-- @key alt: why`) is another reading of the brief that is correct too: matching any one is a match.

-- @q1a
select E.eventNo, E.eventDateTime, T.tripNo, T.startDate, T.EndDate
from tblEvent E inner join tblTrip T on T.tripNo = E.tripNo
where E.eventDateTime not between T.startDate and T.EndDate

-- @q1b
select S.sensorNo, S.producationDate, V.licensePlate, S.installationDate
from tblSensor S inner join tblVehicle V on V.licensePlate = S.licensePlate
where year(S.installationDate) < V.manufactureYear

-- @q1b alt: "תאריך הייצור" נקרא כשנת הייצור של הרכב
select S.sensorNo, V.manufactureYear, V.licensePlate, S.installationDate
from tblSensor S inner join tblVehicle V on V.licensePlate = S.licensePlate
where year(S.installationDate) < V.manufactureYear

-- @q1c
select V.licensePlate, V.licenseType, D.ID, D.licenseType
from tblDriver D inner join tblAssociateTo AsT on D.ID = AsT.ID
  inner join tblVehicle V on V.licensePlate = AsT.licensePlate
where D.licenseType < V.licenseType

-- @q2
select distinct VF.fleetNo, VF.district, V.licensePlate, V.manufactureYear, V.noOfSeats, M.manufacturerName
from tblVehicleFleet VF inner join tblVehicle V on VF.fleetNo = V.fleeNo
  inner join tblManufacturer M on M.manufacturerNo = V.manufacturerNo
  inner join tblAssociateTo AsT on AsT.licensePlate = V.licensePlate
where V.manufactureYear < 2019 and V.noOfSeats > 5

-- @q3
select D.ID, D.firstName + ' ' + D.lastName as fullName, D.licenseType, datediff(year, D.dateOfbirth, getdate()) as age,
  V.licensePlate, V.manufactureYear, AsT.associationDate
from tblDriver D inner join tblAssociateTo AsT on D.ID = AsT.ID
  inner join tblVehicle V on V.licensePlate = AsT.licensePlate
  left outer join tblTrip T on T.licensePlate = AsT.licensePlate and T.ID = AsT.ID
where datediff(month, AsT.associationDate, getdate()) <= 6 and T.tripNo is null

-- @q3 alt: השם המלא בשתי עמודות (שם פרטי ושם משפחה)
select D.ID, D.firstName, D.lastName, D.licenseType, datediff(year, D.dateOfbirth, getdate()) as age,
  V.licensePlate, V.manufactureYear, AsT.associationDate
from tblDriver D inner join tblAssociateTo AsT on D.ID = AsT.ID
  inner join tblVehicle V on V.licensePlate = AsT.licensePlate
  left outer join tblTrip T on T.licensePlate = AsT.licensePlate and T.ID = AsT.ID
where datediff(month, AsT.associationDate, getdate()) <= 6 and T.tripNo is null

-- @q4
select R.roadNo, R.roadName, R.roadType, SR1.sectionNo, SR1.speedLimit, SR2.sectionNo, SR2.speedLimit,
  SR2.speedLimit - SR1.speedLimit as speedDiff
from tblSectionOfRoad SR1 inner join tblSectionOfRoad SR2 on SR1.roadNo = SR2.roadNo
  inner join tblRoad R on SR1.roadNo = R.roadNo
where SR1.sectionNo + 1 = SR2.sectionNo and SR1.speedLimit * 1.5 <= SR2.speedLimit

-- @q5
select VF.fleetNo, VF.district, V.licensePlate, V.manufactureYear, V.licenseType
from tblVehicleFleet VF inner join tblVehicle V on VF.fleetNo = V.fleeNo
  left outer join tblAssociateTo AsT on V.licensePlate = AsT.licensePlate
where AsT.ID is null

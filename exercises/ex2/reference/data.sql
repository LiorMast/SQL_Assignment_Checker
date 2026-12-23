-- Exercise 2: the test data every answer and every reference query (queries.sql) runs on, after Exercise 1's schema.
-- Each row names the edge case it is for. Dates that the questions measure from today are relative to GETDATE(),
-- and the data stays clear of where valid readings of the brief disagree: assignments are 1–4 months or a year and
-- more old (never 5–8 months: "the last half year" by DATEDIFF(month) or DATEADD), every driver's birthday is today and
-- the ages are multiples of 4 (age by DATEDIFF(year), the exact age and days / 365 or 365.25 agree on any date),
-- every vehicle has a manufacturer, no speed limit is 0 (a ratio of speeds
-- would divide by zero), and no section number is 0 (sectionNo is tinyint: S2.sectionNo - 1 = S1.sectionNo would
-- overflow below 0).

-- Fleets 1–3 (fleetNo is IDENTITY). Fleet 3 has no vehicle: q5 starting from the fleet with a LEFT JOIN returns it.
insert into tblVehicleFleet (establishDate, district) values ('2010-01-01', 'C')
insert into tblVehicleFleet (establishDate, district) values ('2012-05-05', 'N')
insert into tblVehicleFleet (establishDate, district) values ('2015-03-03', 'J')

insert into tblManufacturer (manufacturerNo, manufacturerName) values (1, 'Toyota'), (2, 'Volvo'), (3, 'Mercedes')

insert into tblVehicle (licensePlate, manufactureYear, airPressure, noOfSeats, licenseType, fleeNo, manufacturerNo) values
-- q2: in (before 2019, 7 seats) and assigned twice: returned once only with DISTINCT.
('10000001', 2015, 32, 7, 'B', 1, 1),
-- q2: made in 2019 (not before 2019).
('10000002', 2019, 32, 7, 'B', 1, 2),
-- q2: exactly 5 seats (not more than 5).
('10000003', 2016, 32, 5, 'B', 2, 1),
-- q2: never assigned (out); q5: in.
('10000004', 2017, 32, 9, 'C', 2, 3),
-- q2: in, assigned to two drivers; q1c: needs D, both its drivers have less.
('10000005', 2018, 32, 6, 'D', 2, 2),
-- q5: never assigned, in fleet 1.
('10000006', 2020, 32, 4, 'A', 1, 1),
-- q5: assigned, with no date (out; IS NULL on associationDate, which may be NULL, returns it); q2: out (2021, 4 seats).
('10000007', 2021, 32, 4, 'B', 1, 1)

insert into tblDriver (ID, drivingLicense, firstName, lastName, licenseType, dateOfbirth) values
('000000001', 1001, 'Dana', 'Levi', 'B', dateadd(year, -36, cast(getdate() as date))),
('000000002', 1002, 'Avi', 'Cohen', 'C', dateadd(year, -40, cast(getdate() as date))),
('000000003', 1003, 'Noa', 'Mizrahi', 'B', dateadd(year, -28, cast(getdate() as date))),
('000000004', 1004, 'Yossi', 'Peretz', 'D', dateadd(year, -52, cast(getdate() as date))),
('000000005', 1005, 'Gil', 'Katz', 'A', dateadd(year, -44, cast(getdate() as date)))

insert into tblAssociateTo (licensePlate, ID, associationDate) values
-- q3: a month old, no trip of its own, but its vehicle has a trip by another driver (joining the trip on the plate
-- alone loses it); q1c: same license type (out).
('10000001', '000000001', cast(dateadd(month, -1, getdate()) as date)),
-- q3: two years old (out); q1c: the driver's license is higher than the vehicle's (out; in with <>).
('10000001', '000000002', '2024-12-01'),
-- q3: two months old with a trip (out).
('10000002', '000000003', cast(dateadd(month, -2, getdate()) as date)),
-- q3: three months old, no trip, though its driver has a trip on another vehicle (joining the trip on the driver alone
-- loses it).
('10000003', '000000003', cast(dateadd(month, -3, getdate()) as date)),
-- q3: a year old, no trip (out); q1c: B on a vehicle that needs D (in).
('10000005', '000000001', cast(dateadd(year, -1, getdate()) as date)),
-- q3: four months old, no trip (in); q1c: C on a vehicle that needs D (in).
('10000005', '000000002', cast(dateadd(month, -4, getdate()) as date)),
-- q5: an assignment with no date (its vehicle is out); q3: no date, so not in the last half year (out); q1c: same
-- license type (out).
('10000007', '000000001', null),
-- q1c: A on a vehicle that needs B (in; a ranking of B, C and D alone loses it); q3: a year old (out).
('10000002', '000000005', cast(dateadd(year, -1, getdate()) as date)),
-- q3: ten months old, no trip (out; in with the last year); q1c: the driver's license is higher (out).
('10000002', '000000004', cast(dateadd(month, -10, getdate()) as date)),
-- q3: a month old, its only trip still under way (out; IS NULL on the trip's EndDate returns it); q1c: higher (out).
('10000003', '000000004', cast(dateadd(month, -1, getdate()) as date))

-- Trips 1–4 (tripNo is IDENTITY).
insert into tblTrip (startDate, EndDate, NoOfKM, avgSpeed, licensePlate, ID) values ('2025-01-10 08:00', '2025-01-10 10:00', 120, 60, '10000001', '000000002')
insert into tblTrip (startDate, EndDate, NoOfKM, avgSpeed, licensePlate, ID) values (dateadd(day, -20, getdate()), dateadd(hour, 2, dateadd(day, -20, getdate())), 80, 40, '10000002', '000000003')
-- Still under way (no EndDate).
insert into tblTrip (startDate, EndDate, NoOfKM, avgSpeed, licensePlate, ID) values ('2025-06-01 08:00', null, 10, 30, '10000001', '000000002')
-- q3: under way too, by the driver assigned to 10000003 a month ago.
insert into tblTrip (startDate, EndDate, NoOfKM, avgSpeed, licensePlate, ID) values (dateadd(day, -3, getdate()), null, 5, 30, '10000003', '000000004')

insert into tblRoad (roadNo, roadName, roadType) values (1, 'Ayalon', 'C'), (2, 'Herzl', 'L'), (3, 'Begin', 'M'), (4, 'Hanasi', 'D')

insert into tblSectionOfRoad (roadNo, sectionNo, speedLimit, startPoint, rendPoint) values
-- q4: 40 → 60 is exactly 1.5 times (in; an integer ratio 60 / 40 = 1 loses it); 60 → 80 is less (out); sections 1 and
-- 3 (40 → 80) are not consecutive (out).
(1, 1, 40, 0, 10), (1, 2, 60, 10, 20), (1, 3, 80, 20, 30),
-- q4: 50 → 50 (out), 50 → 100 (in); sections 1 and 3 are 2 times apart but not consecutive (out).
(2, 1, 50, 0, 5), (2, 2, 50, 5, 10), (2, 3, 100, 10, 15),
-- q4: section 1 of road 3 and section 2 of road 4 are consecutive numbers 3 times apart, on different roads (out).
(3, 1, 30, 0, 8),
(4, 2, 90, 0, 12), (4, 3, 100, 12, 20)

insert into tblTripInSection (tripNo, roadNo, sectionNo) values (1, 1, 1), (2, 1, 1), (3, 1, 1)

insert into tblEvent (eventNo, eventDateTime, longtitude, latitude, eventType, severityGrade, tripNo, roadNo, sectionNo) values
-- q1a: during trip 1 (out).
(1, '2025-01-10 09:00', 34.8, 32.1, 'A', 2, 1, 1, 1),
-- q1a: before trip 1 started (in).
(2, '2025-01-10 07:00', 34.8, 32.1, 'D', 3, 1, 1, 1),
-- q1a: after trip 1 ended (in; checking only the start loses it).
(3, '2025-01-10 11:00', 34.8, 32.1, 'S', 1, 1, 1, 1),
-- q1a: before trip 3, which is still under way, started (in).
(4, '2025-05-31 08:00', 34.8, 32.1, 'B', 4, 3, 1, 1),
-- q1a: after trip 3 started; it has no end yet (out).
(5, '2025-06-02 08:00', 34.8, 32.1, 'A', 2, 3, 1, 1),
-- q1a: exactly when trip 1 started, and exactly when it ended (out; in with <= and >=).
(6, '2025-01-10 08:00', 34.8, 32.1, 'A', 2, 1, 1, 1),
(7, '2025-01-10 10:00', 34.8, 32.1, 'A', 2, 1, 1, 1)

insert into tblSensor (sensorNo, producationDate, licensePlate, installationDate) values
-- q1b: installed in 2014 in a vehicle made in 2015 (in).
(1, '2013-01-01', '10000001', '2014-06-01'),
-- q1b: installed in the year the vehicle was made (out; in with <=).
(2, '2014-01-01', '10000001', '2015-03-01'),
-- q1b: installed after the vehicle was made (out).
(3, '2015-01-01', '10000004', '2018-01-01'),
-- q1b: installed in 2012 in a vehicle made in 2018 (in).
(4, '2010-01-01', '10000005', '2012-01-01')

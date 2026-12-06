-- Exercise 1 ("Track The Move"): the course staff's proposed solution, SQL Server DDL.
-- Taken from "פתרון מטלה 1.doc" with its tracked changes accepted (tools/accept-changes.py), then fixed:
--   1. tblTrip: the CHECK is startDate < EndDate (it was reversed: startDate >= EndDate).
--   2. tblTrip: tripNo is INT IDENTITY (the brief asks for an automatic running number per trip).
--   3. tblElectricVehicle, tblFuelVehicle: licensePlate is the primary key (the tables had none).
--   4. tblDriver: picture is varbinary(max) (plain varbinary is varbinary(1), one byte).
--   5. tblDatum: outsideTemp is smallint without the >0 check (outside temperatures can be below zero; tinyint can't).
--   6. tblEvent: the missing comma before the FOREIGN KEY clause (the statement failed without it).
--   7. The Hebrew in the comments that list the codes is restored (the document had it in the wrong encoding).
-- Kept as written: the typos in column names (fleeNo, producationDate, KMperBattary, longtitude, powerPrecentage,
-- rendPoint), IDENTITY on fleetNo, and fuelType's four codes (no code for diesel).

create table tblVehicleFleet(
fleetNo smallint identity (1,1) primary key,
establishDate date default getdate(),
-- צפון N, חיפה H, ת"א T, המרכז C, ירושלים J, הדרום S, יהודה ושומרון Y
district char(1) not null check (district in ('N', 'H', 'T', 'C', 'J', 'S', 'Y'))
)

create table tblManufacturer(
manufacturerNo int primary key,
manufacturerName varchar(30) not null)

create table tblOilType(
oilName varchar(20) primary key)

create table tblVehicle(
licensePlate char(8) primary key check  (licensePlate like replicate('[0-9]',8)),
manufactureYear smallint check (manufactureYear>1950 and manufactureYear<=year(getdate())),
airPressure float check (airPressure>0),
noOfSeats tinyint check (noOfSeats>0),
licenseType char(1) check (licenseType in('A', 'B', 'C', 'D')),
fleeNo smallint not null foreign key references tblVehicleFleet(fleetNo) on update cascade,
manufacturerNo int foreign key references tblManufacturer(manufacturerNo) on update cascade)

create table tblSensor(
sensorNo int primary key check (sensorNo>0),
producationDate date check (year(producationDate)>1980 and producationDate<=getdate()),
licensePlate char(8) foreign key references tblVehicle (licensePlate),
installationDate date check (installationDate<=getdate()),
check (producationDate<installationDate))

create table tblElectricVehicle (
licensePlate char(8) primary key foreign key references tblVehicle (licensePlate) on delete cascade on update cascade,
batterySize smallint check (batterySize>0),
KMperBattary smallint check (KMperBattary>0))

create table tblFuelVehicle (
licensePlate char(8) primary key foreign key references tblVehicle (licensePlate) on delete cascade on update cascade,
-- אוקטן 95, אוקטן 96, אוקטן 98, סולר, גז
fuelType char(2) check (fuelType in('G','O8', 'O6', 'O5')),
oilName varchar(20) foreign key references tblOilType(oilName))

create table tblDriver(
ID char(9) primary key  check  (ID like replicate('[0-9]',9)),
drivingLicense int unique not null check(drivingLicense>0),
firstName varchar(30) not null,
lastName varchar(30) not null,
licenseType char(1) check (licenseType in('A', 'B', 'C', 'D')),
dateOfbirth date check (year(dateOfbirth)>1920 and datediff(year, dateOfbirth, getdate())>=18),
picture varbinary(max))

create table tblAssociateTo(
licensePlate char(8) foreign key references tblVehicle (licensePlate) on delete cascade on update cascade,
ID char(9) foreign key references tblDriver(ID),
associationDate date check (year(associationDate)>1980 and associationDate<=getdate()),
primary key (licensePlate, ID))

create table tblTrip(
tripNo int identity (1,1) primary key,
startDate datetime not null default getdate(),
EndDate datetime,
NoOfKM smallint check (NoOfKM>0),
avgSpeed float check (avgSpeed>0),
licensePlate char(8),
ID char(9),
check ((startDate<EndDate) or EndDate is null),
foreign key (licensePlate, ID) references tblAssociateTo(licensePlate, ID))

create table tblDatum(
datumNo bigint primary key,
speed float check (speed>0),
longtitude float,
latitude float,
airPressure float check (airPressure>0),
engineTemp tinyint check (engineTemp>0),
powerPrecentage float check (powerPrecentage>0),
noOfKm smallint check (noOfKm>0),
outsideTemp smallint,
tripNo int not null foreign key references tblTrip(tripNo) on delete cascade on update cascade)

create table tblRoad(
roadNo int primary key,
roadName varchar(30) not null,
-- כביש ארצי ראשי, כביש ארצי, כביש אזורי, כביש מקומי
roadType char(1) check (roadType in('C', 'M', 'D', 'L')))

create table tblSectionOfRoad(
roadNo int foreign key references tblRoad(roadNo) on delete cascade on update cascade,
sectionNo tinyint check (sectionNo>=0),
speedLimit smallint check (speedLimit>=0),
startPoint float,
rendPoint float,
primary key(roadNo, sectionNo))

create table tblTripInSection(
tripNo int foreign key references tblTrip(tripNo) on delete cascade on update cascade,
roadNo int,
sectionNo tinyint,
foreign key (roadNo, sectionNo) references tblSectionOfRoad (roadNo,sectionNo),
primary key(tripNo,roadNo, sectionNo))

create table tblEvent(
eventNo bigint primary key,
eventDateTime datetime check (year(eventDateTime)>1980 and eventDateTime<=getdate()) default getdate(),
longtitude float,
latitude float,
-- סטייה מנתיב / תאונה / האצה רגעית / בלימת פתע
eventType char(1) check (eventType in ('A', 'D', 'S', 'B')),
severityGrade tinyint check(severityGrade between 1 and 5),
tripNo int not null,
roadNo int not null,
sectionNo tinyint not null,
foreign key (tripNo, roadNo, sectionNo) references tblTripInSection(tripNo,roadNo,sectionNo))

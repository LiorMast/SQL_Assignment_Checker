-- Synthetic: exercises/ex1/reference/schema.sql rewritten by hand in MySQL (backticks, AUTO_INCREMENT, ENUM).
CREATE DATABASE IF NOT EXISTS `track_the_move`;
USE `track_the_move`;

CREATE TABLE `fleet` (
  `fleetNo` SMALLINT AUTO_INCREMENT PRIMARY KEY,
  `establishDate` DATE,
  `district` ENUM('צפון', 'חיפה', 'תל אביב', 'מרכז', 'ירושלים', 'דרום', 'יהודה ושומרון') NOT NULL
);

CREATE TABLE `manufacturer` (
  `manufacturerNo` INT PRIMARY KEY,
  `manufacturerName` VARCHAR(30) NOT NULL
);

CREATE TABLE `oil_type` (
  `oilName` VARCHAR(20) PRIMARY KEY
);

CREATE TABLE `vehicle` (
  `licensePlate` CHAR(8) PRIMARY KEY,
  `manufactureYear` SMALLINT CHECK (`manufactureYear` > 1950),
  `airPressure` FLOAT CHECK (`airPressure` > 0),
  `noOfSeats` TINYINT CHECK (`noOfSeats` > 0),
  `licenseType` ENUM('A', 'B', 'C', 'D'),
  `fleetNo` SMALLINT NOT NULL,
  `manufacturerNo` INT,
  FOREIGN KEY (`fleetNo`) REFERENCES `fleet` (`fleetNo`) ON UPDATE CASCADE,
  FOREIGN KEY (`manufacturerNo`) REFERENCES `manufacturer` (`manufacturerNo`) ON UPDATE CASCADE
);

CREATE TABLE `sensor` (
  `sensorNo` INT PRIMARY KEY CHECK (`sensorNo` > 0),
  `productionDate` DATE,
  `licensePlate` CHAR(8),
  `installationDate` DATE,
  CHECK (`productionDate` < `installationDate`),
  FOREIGN KEY (`licensePlate`) REFERENCES `vehicle` (`licensePlate`)
);

CREATE TABLE `electric_vehicle` (
  `licensePlate` CHAR(8) PRIMARY KEY,
  `batterySize` SMALLINT CHECK (`batterySize` > 0),
  `kmPerBattery` SMALLINT CHECK (`kmPerBattery` > 0),
  FOREIGN KEY (`licensePlate`) REFERENCES `vehicle` (`licensePlate`) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE `fuel_vehicle` (
  `licensePlate` CHAR(8) PRIMARY KEY,
  `fuelType` ENUM('95', '96', '98', 'diesel', 'gas'),
  `oilName` VARCHAR(20),
  FOREIGN KEY (`licensePlate`) REFERENCES `vehicle` (`licensePlate`) ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY (`oilName`) REFERENCES `oil_type` (`oilName`)
);

CREATE TABLE `driver` (
  `ID` CHAR(9) PRIMARY KEY,
  `drivingLicense` INT NOT NULL UNIQUE,
  `firstName` VARCHAR(30) NOT NULL,
  `lastName` VARCHAR(30) NOT NULL,
  `licenseType` ENUM('A', 'B', 'C', 'D'),
  `dateOfBirth` DATE,
  `picture` BLOB
);

CREATE TABLE `associate_to` (
  `licensePlate` CHAR(8),
  `ID` CHAR(9),
  `associationDate` DATE,
  PRIMARY KEY (`licensePlate`, `ID`),
  FOREIGN KEY (`licensePlate`) REFERENCES `vehicle` (`licensePlate`) ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY (`ID`) REFERENCES `driver` (`ID`)
);

CREATE TABLE `trip` (
  `tripNo` INT AUTO_INCREMENT PRIMARY KEY,
  `startDate` DATETIME NOT NULL,
  `endDate` DATETIME,
  `noOfKm` SMALLINT CHECK (`noOfKm` > 0),
  `avgSpeed` FLOAT CHECK (`avgSpeed` > 0),
  `licensePlate` CHAR(8),
  `ID` CHAR(9),
  CHECK (`startDate` < `endDate`),
  FOREIGN KEY (`licensePlate`, `ID`) REFERENCES `associate_to` (`licensePlate`, `ID`)
);

CREATE TABLE `datum` (
  `datumNo` BIGINT PRIMARY KEY,
  `speed` FLOAT CHECK (`speed` > 0),
  `longitude` FLOAT,
  `latitude` FLOAT,
  `airPressure` FLOAT CHECK (`airPressure` > 0),
  `engineTemp` TINYINT CHECK (`engineTemp` > 0),
  `powerPercentage` FLOAT CHECK (`powerPercentage` > 0),
  `noOfKm` SMALLINT CHECK (`noOfKm` > 0),
  `outsideTemp` SMALLINT,
  `tripNo` INT NOT NULL,
  FOREIGN KEY (`tripNo`) REFERENCES `trip` (`tripNo`) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE `road` (
  `roadNo` INT PRIMARY KEY,
  `roadName` VARCHAR(30) NOT NULL,
  `roadType` ENUM('כביש ארצי ראשי', 'כביש ארצי', 'כביש אזורי', 'כביש מקומי')
);

CREATE TABLE `section_of_road` (
  `roadNo` INT,
  `sectionNo` TINYINT CHECK (`sectionNo` >= 0),
  `speedLimit` SMALLINT CHECK (`speedLimit` >= 0),
  `startPoint` FLOAT,
  `endPoint` FLOAT,
  PRIMARY KEY (`roadNo`, `sectionNo`),
  FOREIGN KEY (`roadNo`) REFERENCES `road` (`roadNo`) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE `trip_in_section` (
  `tripNo` INT,
  `roadNo` INT,
  `sectionNo` TINYINT,
  PRIMARY KEY (`tripNo`, `roadNo`, `sectionNo`),
  FOREIGN KEY (`tripNo`) REFERENCES `trip` (`tripNo`) ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY (`roadNo`, `sectionNo`) REFERENCES `section_of_road` (`roadNo`, `sectionNo`)
);

CREATE TABLE `event` (
  `eventNo` BIGINT PRIMARY KEY,
  `eventDateTime` DATETIME,
  `longitude` FLOAT,
  `latitude` FLOAT,
  `eventType` ENUM('סטייה מנתיב', 'תאונה', 'האצה רגעית', 'בלימת פתע'),
  `severityGrade` TINYINT CHECK (`severityGrade` BETWEEN 1 AND 5),
  `tripNo` INT NOT NULL,
  `roadNo` INT NOT NULL,
  `sectionNo` TINYINT NOT NULL,
  FOREIGN KEY (`tripNo`, `roadNo`, `sectionNo`) REFERENCES `trip_in_section` (`tripNo`, `roadNo`, `sectionNo`)
);

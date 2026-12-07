CREATE TABLE Test.employee(
  id int unsigned NOT NULL AUTO_INCREMENT,
  first_name varchar(255) NOT NULL,
  last_name CHAR(255) NOT NULL,
  age int unsigned NOT NULL,
  sex enum('man', 'woman') NOT NULL,
  income bigint NOT NULL,
  PRIMARY KEY (`id`)
);

INSERT INTO Test.employee VALUES
   (DEFAULT, 'Ivan', 'Ivanov', 19, 'man', 2000),
   (DEFAULT, 'Lisa', 'Summer', 20, 'woman', 7000),
   (DEFAULT, 'Victoria', 'Brown', 25, 'man', 5000);

CREATE TABLE Test.types_demo(
  id int unsigned NOT NULL AUTO_INCREMENT,
  dec_col decimal(10,2) NOT NULL,
  dt_col datetime NOT NULL,
  d_col date NOT NULL,
  t_col time NOT NULL,
  bool_col tinyint(1) NOT NULL,
  blob_col blob,
  json_col json,
  PRIMARY KEY (`id`)
);

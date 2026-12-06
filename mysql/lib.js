"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getAllPropsOfObj = getAllPropsOfObj;
exports.extractSqlQuery = extractSqlQuery;
/**
 * get all properties from prototype of object
 * @param obj
 * @returns
 */
function getAllPropsOfObj(obj) {
    const set = new Set();
    for (; obj !== null; obj = Object.getPrototypeOf(obj)) {
        const op = Object.getOwnPropertyNames(obj);
        for (let i = 0; i < op.length; i++) {
            const name = op[i];
            set.add(name);
        }
    }
    return Array.from(set);
}
function extractSqlQuery(input) {
    // ORMs (e.g. sequelize) send statements with trailing semicolons; strip them so SQL checks match
    return (typeof input === 'string' ? input : input.sql)
        .trim()
        .toUpperCase()
        .replace(/[\s;]+$/, '');
}

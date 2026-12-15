import { defineGradeSpec } from '../../grader/grade-spec';
import { gradeQueries } from '../../grader/queries/grade';
import { C } from './comments';
import { EX2 } from './exercise';

// One test per submission in .work/ex2/manifest.json.
defineGradeSpec('ex2', gradeQueries(EX2, C));
